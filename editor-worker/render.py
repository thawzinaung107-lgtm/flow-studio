#!/usr/bin/env python3
"""Render an editor project to MP4 with ffmpeg.

Usage: render.py <manifest.json> <output.mp4>
Manifest: {audioUrl, logoUrl?, progressPath?, width, height, brandColor,
           scenes: [{start, end, narration, assetUrl, assetKind}]}
Image scenes get a slow zoom; video scenes are trimmed/looped to the scene
length. Narration is burned as ASS subtitles (Myanmar font downloaded once).
"""
import json
import math
import shutil
import os
import re
import shlex
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
import urllib.request

FONT_URL = "https://github.com/googlefonts/noto-fonts/raw/main/hinted/ttf/NotoSansMyanmar/NotoSansMyanmar-Regular.ttf"
BAKED_FONT_PATH = "/opt/editor/fonts/NotoSansMyanmar-Regular.ttf"
SYSTEM_FONT_PATH = "/usr/share/fonts/truetype/noto/NotoSansMyanmar-Regular.ttf"
RUNTIME_FONT_DIR = "/tmp/editor-fonts"
FONT_DIR = RUNTIME_FONT_DIR
TITLE_EM_FACTOR = 0.68


class Progress:
    def __init__(self, manifest):
        self.path = manifest.get("progressPath")
        self.total = len(manifest["scenes"])

        self.live = bool(manifest.get("heartbeat") and self.path)
        self.lock = threading.Lock()
        self.current = None
        self.recovered = []
        self.activity = 0
        if self.live:
            threading.Thread(target=self._heartbeat, daemon=True).start()

    def _heartbeat(self):
        while True:
            time.sleep(10)
            with self.lock:
                if self.current:
                    self._write()

    def report(self, stage, scene=0, percent=None):
        with self.lock:
            self.current = dict(stage=stage, scene=scene, total=self.total, percent=percent)
            self.activity = time.time()
            self._write()

    def _write(self):
        if not self.path:
            return
        temp = None
        try:
            with tempfile.NamedTemporaryFile(mode="w", dir=os.path.dirname(self.path) or ".",
                                             delete=False) as stream:
                temp = stream.name
                payload = self.current.copy()
                if self.recovered:
                    payload["recovered"] = self.recovered
                if self.live:
                    payload.update(heartbeat=int(time.time()*1000), activity=int(self.activity*1000))
                json.dump(payload, stream)
            os.replace(temp, self.path)
        except (OSError, TypeError, ValueError):
            # Reporting is optional; keep the last complete snapshot on failure.
            if temp:
                try:
                    os.unlink(temp)
                except OSError:
                    pass

    def frames(self, stage, count, scene=0):
        if not self.path:
            return None
        self.report(stage, scene, 0)

        def update(frame):
            self.report(stage, scene, min(100, max(0, frame * 100 // count)))
        return update


def run(cmd, on_frame=None):
    if cmd[0] == "ffmpeg":
        cmd = [cmd[0], "-hide_banner", "-nostats", *cmd[1:]]
    # Keep stderr on disk instead of accumulating ffmpeg's progress output in RAM.
    with tempfile.TemporaryFile(mode="w+b") as errors:
        try:
            if on_frame is None:
                subprocess.run(cmd, check=True, stderr=errors)
            else:
                cmd = [cmd[0], "-progress", "pipe:1", "-nostats", *cmd[1:]]
                with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=errors) as proc:
                    for line in proc.stdout:
                        if line.startswith(b"frame="):
                            try:
                                frame = int(line[6:])
                            except ValueError:
                                continue
                            on_frame(frame)
                    if proc.wait():
                        raise subprocess.CalledProcessError(proc.returncode, cmd)
        except subprocess.CalledProcessError:
            errors.seek(0, os.SEEK_END)
            errors.seek(max(0, errors.tell() - 1500))
            tail = errors.read().decode("utf-8", errors="replace")[-1500:]
            print(f"Command failed: {shlex.join(cmd)}\n{tail}", file=sys.stderr, flush=True)
            raise
        errors.seek(0)
        for line in errors:
            # Keep font diagnostics, not a full encoder log per scene in Docker.
            if b"Loading font file" in line or b"fontselect" in line or b"failed to find any fallback" in line:
                sys.stderr.write(line.decode("utf-8", errors="replace"))


def audio_duration(audio, fallback):
    try:
        result = subprocess.check_output(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of",
             "default=noprint_wrappers=1:nokey=1", audio], text=True,
        )
        duration = float(result.strip())
        if not math.isfinite(duration) or duration <= 0:
            raise ValueError("invalid duration")
        return duration
    except (OSError, subprocess.SubprocessError, ValueError):
        print("Audio duration unavailable; using project duration", file=sys.stderr)
        return fallback


def download(url, path):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=300) as r, open(path, "wb") as f:
        while True:
            chunk = r.read(1 << 20)
            if not chunk:
                break
            f.write(chunk)


def ensure_font():
    os.makedirs(RUNTIME_FONT_DIR, exist_ok=True)
    names = ("NotoSansMyanmar-Regular.ttf", "NotoSansMyanmar-Bold.ttf",
             "NotoSans-Regular.ttf", "NotoSans-Bold.ttf",
             "NotoSansSymbols-Regular.ttf", "NotoSansSymbols2-Regular.ttf")
    for name in names:
        target = os.path.join(RUNTIME_FONT_DIR, name)
        source = next((os.path.join(d, name) for d in
                       ("/opt/editor/fonts", "/usr/share/fonts/truetype/noto")
                       if os.path.isfile(os.path.join(d, name))), None)
        if source and not os.path.exists(target):
            try:
                os.symlink(source, target)
            except OSError:
                shutil.copyfile(source, target)
    regular = os.path.join(RUNTIME_FONT_DIR, names[0])
    if not os.path.isfile(regular):
        download(FONT_URL, regular)
    return RUNTIME_FONT_DIR


def ass_time(sec):
    minutes, cs = divmod(round(sec * 100), 6000)
    h, m = divmod(minutes, 60)
    return f"{h}:{m:02d}:{cs // 100:02d}.{cs % 100:02d}"


def ass_text(value):
    # Never let user text become an ASS override, line break or drawing.
    text = (value or "").translate(str.maketrans({
        "→": " - ", "➔": " - ", "➜": " - ", "—": " - ", "–": " - ",
        "‘": "'", "’": "'", "“": '"', "”": '"',
        "\u200b": "", "\u200c": "", "\ufeff": "", "\u2060": "",
    }))
    text = " ".join(text.split())
    return text.translate(str.maketrans({"\\": "＼", "{": "｛", "}": "｝"}))


def upload(url, path):
    # The transcription image has Python and ffmpeg, but may not have curl.
    with open(path, "rb") as stream:
        req = urllib.request.Request(url, data=stream, method="PUT", headers={
            "Content-Type": "video/mp4", "Content-Length": str(os.path.getsize(path)),
        })
        with urllib.request.urlopen(req, timeout=600) as response:
            response.read()


def ink_for(color):
    """Choose black or white using relative luminance of the opaque title box."""
    def linear(value):
        x = value / 255
        return x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4
    r, g, b = (linear(int(color[i:i+2], 16)) for i in (1, 3, 5))
    return "000000" if 0.2126*r + 0.7152*g + 0.0722*b > 0.179 else "FFFFFF"


def units(text):
    # Conservative widths in em for Noto Sans Myanmar, including stacked marks.
    def width(c):
        if c.isspace():
            return 0.3
        if c in "ိီုူျြွှေဲ" or unicodedata.category(c).startswith("M"):
            return 0.32 if c in "ျြေ" else 0.09
        if c.isascii() and not c.isupper():
            return 0.62
        return 1.05
    return sum(width(c) for c in text)


def caption_lines(text, limit):
    """Break on spaces where possible, keeping Burmese marks with their base."""
    lines = []
    while text:
        width = 0
        gap = safe = 0
        for i, char in enumerate(text):
            if char.isspace():
                gap = i
            if (i and not unicodedata.category(char).startswith(("M", "P"))
                    and text[i-1] not in "္\u200d"
                    and text[i+1:i+2] not in ("်", "္", "\u200d")):
                safe = i
            width += units(char)
            if width > limit and safe:
                cut = gap or safe
                lines.append(text[:cut].rstrip())
                text = text[cut:].lstrip()
                break
        else:
            lines.append(text)
            break
    return lines


def caption_pages(text, limit, start, end):
    lines = caption_lines(text, limit)
    pages = [r"\N".join(lines[i:i+2]) for i in range(0, len(lines), 2)]
    # Keep short final lines on screen long enough to read.
    weights = [max(limit, units(p)) for p in pages]
    total = sum(weights)
    offset = 0
    for page, weight in zip(pages, weights):
        left = start + (end-start) * offset / total
        offset += weight
        yield left, start + (end-start) * offset / total, page


def transcript_windows(segments):
    for segment in segments or []:
        if not isinstance(segment, dict):
            continue
        a, b = segment.get("start"), segment.get("end")
        if (not isinstance(a, (int, float)) or not isinstance(b, (int, float))
                or not math.isfinite(a) or not math.isfinite(b) or b <= a):
            continue
        yield a, b


def timed_caption_pages(text, limit, start, end, segments):
    pages = list(caption_pages(text, limit, 0, 1))
    windows = []
    for a, b in transcript_windows(segments):
        a, b = max(start, a), min(end, b)
        if b > a:
            windows.append((a, b))
    windows.sort()
    merged = []
    for a, b in windows:
        if merged and a <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(b, merged[-1][1]))
        else:
            merged.append((a, b))
    if not merged:
        yield from caption_pages(text, limit, start, end)
        return
    duration = sum(b-a for a, b in merged)
    def at(pos, right=False):
        remaining = pos * duration
        for i, (a, b) in enumerate(merged):
            length = b-a
            if remaining < length - 1e-9 or i == len(merged)-1:
                return min(b, a + remaining)
            if abs(remaining-length) < 1e-9:
                return merged[i+1][0] if right else b
            remaining -= length
        return merged[-1][1]
    for a, b, page in pages:
        yield at(a, True), at(b), page


def rounded_rect_ass(width, height, radius):
    """Draw clockwise from the top edge, closing with the top-left curve."""
    r = min(radius, width // 4, height // 4)
    k = 0.55228475 * r
    right, bottom = width - r, height - r
    return (
        f"m {r} 0 l {right} 0 b {right+k:.8f} 0 {width} {r-k:.8f} {width} {r} "
        f"l {width} {bottom} b {width} {bottom+k:.8f} {right+k:.8f} {height} {right} {height} "
        f"l {r} {height} b {r-k:.8f} {height} 0 {bottom+k:.8f} 0 {bottom} "
        f"l 0 {r} b 0 {r-k:.8f} {r-k:.8f} 0 {r} 0"
    )


def write_captions(manifest, ass):
    w, h = manifest["width"], manifest["height"]
    # libass scales by line height. Myanmar glyphs fill about half that height.
    size = min(w, h) // (10 if h > w else 12)
    # ASS stores colours in BGR order. Keep unbranded titles white.
    color = str(manifest.get("brandColor", ""))
    title_color = color[5:7] + color[3:5] + color[1:3] if re.fullmatch(r"#[0-9a-fA-F]{6}", color) else "FFFFFF"
    margin = w // 13
    max_box_w = w - 2 * margin
    limit = max_box_w * 2.05 / size
    title_size = int(size * 0.85)
    top_y = max(h // 7, min(w, h) // 8 + 48)
    pad_x, pad_y = int(title_size * 0.55), int(title_size * 0.24)
    inner = max_box_w - 2 * pad_x
    title_limit = max(6.0, inner / (title_size * TITLE_EM_FACTOR))
    # Let a lone word shrink to 28px before resorting to cluster-safe breaks.
    word_limit = max(title_limit, inner / (28 * TITLE_EM_FACTOR))
    cx = w // 2
    with open(ass, "w", encoding="utf-8") as f:
        f.write(
            "[Script Info]\nScriptType: v4.00+\nWrapStyle: 2\nScaledBorderAndShadow: yes\n"
            f"PlayResX: {w}\nPlayResY: {h}\n\n"
            "[V4+ Styles]\n"
            "Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, "
            "Bold, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV\n"
            f"Style: Default,Noto Sans Myanmar,{size},&H00FFFFFF,&H00120C09,&H90000000,"
            f"-1,1,{max(2, size//22)},1,2,{margin},{margin},{h // 7 if h > w else h // 10}\n"
            f"Style: Title,Noto Sans Myanmar,{title_size},&H00{title_color},&H48101014,&H00000000,"
            f"-1,1,2,0,5,{margin},{margin},{top_y}\n"
            f"Style: TitleBg,Noto Sans Myanmar,{title_size},&H54101014,&H38FFFFFF,&H00000000,"
            "0,1,1.5,0,7,0,0,0\n\n"
            "[Events]\nFormat: Layer, Start, End, Style, Text\n"
        )
        for scene in manifest["scenes"]:
            text = ass_text(scene.get("narration"))
            title = ass_text(scene.get("onScreenText"))
            start, end = scene["start"], scene["end"]
            if title and title.strip(" ။၊.…!?") != text.strip(" ။၊.…!?"):
                pages = (caption_pages(title, title_limit, start, end) if " " in title else
                         caption_pages(title, word_limit, start, end))
                for a, b, page in pages:
                    lines = page.split(r"\N")
                    max_units = max(units(line) for line in lines)
                    effective_title_size = title_size
                    override = ""
                    if max_units * title_size * TITLE_EM_FACTOR > inner:
                        fit = inner / (max_units * TITLE_EM_FACTOR)
                        # A single cluster can have no safe break, even at 28px.
                        effective_title_size = int(fit) or fit
                        override = rf"{{\fs{effective_title_size}}}"
                    box_w = min(max_box_w, max(int(effective_title_size * 3.5),
                                math.ceil(max_units * effective_title_size * TITLE_EM_FACTOR) + 2 * pad_x))
                    box_h = len(lines) * int(effective_title_size * 1.05) + 2 * pad_y
                    box_x = (w - box_w) // 2
                    cy = top_y + box_h // 2
                    path = rounded_rect_ass(box_w, box_h, max(12, title_size // 4))
                    times = f"{ass_time(a)},{ass_time(b)}"
                    f.write(f"Dialogue: 1,{times},TitleBg,{{\\an7\\pos({box_x},{top_y})\\p1}}{path}{{\\p0}}\n"
                            f"Dialogue: 2,{times},Title,{{\\an5\\pos({cx},{cy})}}{override}{page}\n")
            for a, b, page in timed_caption_pages(text, limit, start, end, manifest.get("transcriptSegments")):
                f.write(f"Dialogue: 0,{ass_time(a)},{ass_time(b)},Default,{page}\n")


def caption_filter(path, fonts_dir=FONT_DIR):
    # The generic subtitles filter can use simple shaping even with HarfBuzz
    # installed. Myanmar requires reordering before drawing vowels and medials.
    return f"ass=filename={path}:shaping=complex:fontsdir={fonts_dir}"


FPS = 30
VO_TOLERANCE = 0.15
OVERLAP = 11
COLOR_ARGS = ["-color_range", "tv", "-colorspace", "bt709",
              "-color_primaries", "bt709", "-color_trc", "bt709"]


def rescale_scenes_to_duration(scenes, target_duration):
    """Shorten a continuous plan, keeping the original if it cannot fit safely."""
    if not scenes or isinstance(target_duration, bool):
        return scenes
    try:
        target_duration = float(target_duration)
        current_end = float(scenes[-1]["end"])
        if (not math.isfinite(target_duration) or not math.isfinite(current_end)
                or target_duration < len(scenes) / FPS or current_end <= target_duration + VO_TOLERANCE):
            return scenes
        lengths = []
        previous = 0.0
        for scene in scenes:
            end = float(scene["end"])
            if not math.isfinite(end) or end <= previous or float(scene["start"]) != previous:
                return scenes
            lengths.append(end - previous)
            previous = end
    except (KeyError, TypeError, ValueError, OverflowError):
        return scenes

    scale = target_duration / current_end
    frame = 1 / FPS
    constrained = min(lengths) * scale < frame
    if constrained:
        # Pin the shortest scenes to one frame, sharing the remaining time
        # proportionally among the others. At least one scene always fits.
        remaining = current_end
        for count, length in enumerate(sorted(lengths), 1):
            if length * scale >= frame or count == len(scenes):
                break
            remaining -= length
            scale = (target_duration - count / FPS) / remaining

    scaled = []
    start = 0.0
    for i, (scene, length) in enumerate(zip(scenes, lengths)):
        if i == len(scenes) - 1:
            end = target_duration
        elif constrained:
            end = start + max(frame, length * scale)
        else:
            end = float(scene["end"]) * scale
        if end - start < frame - 1e-12:  # Unrepresentable boundary at extreme magnitudes.
            return scenes
        scaled.append({**scene, "start": start, "end": end})
        start = end
    return scaled


def scene_plan(scenes, duration):
    boundaries = [0]
    for i, scene in enumerate(scenes):
        end = scenes[i+1]["start"] if i+1 < len(scenes) else duration
        boundaries.append(max(boundaries[-1]+1, math.ceil(end * FPS - 1e-8) if i+1 == len(scenes) else round(end * FPS)))
    lengths = [b-a for a, b in zip(boundaries, boundaries[1:])]
    transitions = [lengths[i] >= 36 and lengths[i+1] >= 36 for i in range(len(lengths)-1)]
    return lengths, transitions


def audio_filter_plan(has_voiceover, has_bgm, duration, bgm_volume_db=-22):
    """Return the bounded FFmpeg audio graph and output label for the four mix modes."""
    duration = max(1 / FPS, float(duration))
    if has_voiceover and has_bgm:
        volume = max(-36.0, min(0.0, float(bgm_volume_db)))
        return (f"[1:a]atrim=duration={duration:.6f},asetpts=PTS-STARTPTS[vo];"
                f"[2:a]atrim=duration={duration:.6f},asetpts=PTS-STARTPTS,volume={volume}dB,"
                f"afade=t=in:st=0:d=1,afade=t=out:st={max(0,duration-2):.6f}:d={min(2,duration):.6f}[music];"
                "[vo][music]amix=inputs=2:duration=first:dropout_transition=2:normalize=0[aout]", "[aout]")
    if has_voiceover:
        return f"[1:a]atrim=duration={duration:.6f},asetpts=PTS-STARTPTS[aout]", "[aout]"
    if has_bgm:
        volume = max(-36.0, min(0.0, float(bgm_volume_db)))
        return (f"[1:a]atrim=duration={duration:.6f},asetpts=PTS-STARTPTS,volume={volume}dB,"
                f"afade=t=in:st=0:d=1,afade=t=out:st={max(0,duration-2):.6f}:d={min(2,duration):.6f}[aout]", "[aout]")
    return None, "silent"


def motion_filter(w, h, frames, index, hint=""):
    hint = (hint or "").lower()
    choices = ("zoom in", "pan right", "zoom out", "pan left")
    move = next ( (x for x in ("zoom out", "pan left", "pan right", "tilt up", "tilt down", "zoom in") if x in hint), choices[index % len(choices)])
    progress = f"(1-cos(PI*on/{max(1, frames-1)}))/2"
    z = {"zoom in": f"1+0.08*{progress}", "zoom out": f"1.08-0.08*{progress}"}.get(move, "1.08")
    xpart = progress if move == "pan right" else f"1-{progress}" if move == "pan left" else "0.5"
    ypart = progress if move == "tilt down" else f"1-{progress}" if move == "tilt up" else "0.5"
    return (f"scale={w*2}:{h*2}:force_original_aspect_ratio=increase,crop={w*2}:{h*2},"
            f"zoompan=z='{z}':x='max(0,min(iw-iw/zoom,(iw-iw/zoom)*({xpart})))':"
            f"y='max(0,min(ih-ih/zoom,(ih-ih/zoom)*({ypart})))':d={frames}:s={w}x{h}:fps=30,setsar=1")


def join_scenes(segments, lengths, transitions, work, progress=None):
    # Each item carries its logical duration and the index of its last scene.
    items = [(path, length, i) for i, (path, length) in enumerate(zip(segments, lengths))]
    merged = 0
    level = 0
    while len(items) > 1:
        result = []
        for group_start in range(0, len(items), 2):
            group = items[group_start:group_start+2]
            if len(group) == 1:
                result.append(group[0])
                continue
            left, right = group
            previous_end = left[2]
            elapsed = left[1] + right[1]
            path = f"{work}/join-{level}-{group_start}.mp4"
            def merge(crossfade):
                left_trim = "" if crossfade else f",trim=end_frame={left[1]}"
                normalize = "format=yuv420p,setsar=1,settb=1/30,setpts=N/30/TB,fps=30"
                filters = [f"[0:v]{normalize}{left_trim}[v0]", f"[1:v]{normalize}[v1]"]
                expected_frames = left[1] + right[1]
                if crossfade:
                    filters.append(f"[v0][v1]xfade=transition=fade:duration={OVERLAP/FPS:.9f}:offset={left[1]/FPS:.9f}[out]")
                else:
                    filters.append("[v0][v1]concat=n=2:v=1:a=0[out]")
                filters.append(f"[out]trim=end_frame={expected_frames},setpts=N/30/TB[out_exact]")
                run(["ffmpeg", "-y", "-filter_complex_threads", "1", "-i", left[0], "-i", right[0],
                     "-filter_complex", ";".join(filters), "-map", "[out_exact]", "-an", "-fps_mode", "cfr", "-r", str(FPS),
                     "-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-pix_fmt", "yuv420p", *COLOR_ARGS, path])
            if transitions[previous_end]:
                try:
                    merge(True)
                except subprocess.CalledProcessError:
                    print("Crossfade failed; using a hard cut", file=sys.stderr, flush=True)
                    merge(False)
            else:
                merge(False)
            merged += 1
            if progress:
                progress.report("join", percent=merged * 100 // (len(segments) - 1))
            for input_path, _, _ in group:
                os.remove(input_path)
            result.append((path, elapsed, group[-1][2]))
        items = result
        level += 1
    return items[0][0]


def verify_image(path):
    # Decode one frame exactly once. Looping a truncated PNG can keep FFmpeg
    # alive forever without producing even a single frame.
    try:
        check = subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-xerror",
            "-protocol_whitelist", "file", "-threads", "1", "-max_pixels", "33554432",
            "-i", path, "-map", "0:v:0", "-frames:v", "1", "-vf", "scale=1:1",
            "-pix_fmt", "rgb24", "-threads", "1", "-f", "rawvideo", "pipe:1"],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=20)
        return check.returncode == 0 and len(check.stdout) == 3
    except subprocess.TimeoutExpired:
        return False


def load_still(scene, path, number, progress):
    if verify_image(path):
        return
    with open(path, "rb") as source:
        png = source.read(8) == bytes.fromhex("89504e470d0a1a0a")
        source.seek(max(0, os.path.getsize(path) - 12))
        truncated = png and source.read() != bytes.fromhex("0000000049454e44ae426082")
    reason = "truncated PNG" if truncated else "decode failed"
    print(f"Scene {number} invalid image: {reason}", file=sys.stderr, flush=True)
    for key, kind in [("thumbnailUrl", "thumbnail"), ("replacementUrl", "previous")]:
        if not scene.get(key):
            continue
        try:
            download(scene[key], path)
            if verify_image(path):
                progress.recovered.append(dict(scene=number, source=kind, reason=reason))
                return
        except OSError:
            continue
    print(f"Command failed: invalid image at scene {number}", file=sys.stderr, flush=True)
    raise SystemExit(42)


def main():
    manifest = json.load(open(sys.argv[1]))
    output = sys.argv[2]
    w, h = manifest["width"], manifest["height"]
    progress = Progress(manifest)
    progress.report("assets")
    work = "/tmp/render"
    os.makedirs(work, exist_ok=True)
    try:
        font_dir = ensure_font()
    except Exception as e:
        font_dir = FONT_DIR
        print("font setup failed", e)
    scenes = manifest["scenes"]
    if not scenes:
        raise ValueError("Project has no scenes")
    scene_duration = max(float(scenes[-1]["end"]), 1 / FPS)
    audio_url = manifest.get("audioUrl")
    bgm_url = manifest.get("bgmUrl")
    audio = None
    if audio_url:
        audio = f"{work}/audio"
        download(audio_url, audio)
        vo_duration = audio_duration(audio, scene_duration)
        duration = max(scene_duration, vo_duration)
        cutoff = vo_duration + VO_TOLERANCE
        if scene_duration > cutoff:
            windows = transcript_windows(manifest.get("transcriptSegments"))
            if not any(end > cutoff for _, end in windows):
                scenes = manifest["scenes"] = rescale_scenes_to_duration(scenes, vo_duration)
                # If a frame per scene won't fit, the helper preserves the original plan.
                duration = float(scenes[-1]["end"])
    else:
        duration = scene_duration
    lengths, transitions = scene_plan(scenes, duration)
    total_frames = sum(lengths)
    total = total_frames / FPS
    bgm = None
    if bgm_url:
        bgm = f"{work}/bgm"
        download(bgm_url, bgm)
    logo = None
    if manifest.get("logoUrl"):
        logo = f"{work}/logo"
        download(manifest["logoUrl"], logo)
    segments = []
    for i, scene in enumerate(scenes):
        frames = lengths[i] + (OVERLAP if i < len(transitions) and transitions[i] else 0)
        asset = f"{work}/asset{i}"
        progress.report("assets", i + 1)
        download(scene["assetUrl"], asset)
        seg = f"{work}/seg{i}.mp4"
        if scene["assetKind"] == "video":
            vf = f"scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},fps=30,setsar=1"
            input_args = ["-stream_loop", "-1", "-i", asset]
        else:
            load_still(scene, asset, i + 1, progress)
            vf = motion_filter(w, h, frames, i, scene.get("motion"))
            # zoompan d=frames supplies the full duration from a single frame.
            input_args = ["-nostdin", "-xerror", "-protocol_whitelist", "file", "-i", asset]
        vf += ",scale=in_range=auto:out_range=tv,format=yuv420p,setsar=1"
        run(["ffmpeg", "-y", *input_args, "-frames:v", str(frames), "-vf", vf, "-an", "-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-pix_fmt", "yuv420p", *COLOR_ARGS, seg],
            progress.frames("scene", frames, i + 1))
        os.remove(asset)
        segments.append(seg)
    progress.report("join")
    joined = join_scenes(segments, lengths, transitions, work, progress)
    ass = f"{work}/subs.ass"
    write_captions(manifest, ass)
    inputs = ["-i", joined]
    out_total = total + 0.5
    out_frames = total_frames + round(0.5 * FPS)
    tail_frames = out_frames - total_frames
    filters = [f"[0:v]{caption_filter(ass, font_dir)},trim=end_frame={total_frames},tpad=stop_mode=clone:stop={tail_frames},setpts=N/30/TB[v0]"]
    last = "[v0]"
    next_input_idx = 1
    if audio:
        inputs += ["-i", audio]
        next_input_idx += 1
    if bgm:
        inputs += ["-stream_loop", "-1", "-i", bgm]
        next_input_idx += 1
    if logo:
        inputs += ["-i", logo]
        logo_w = max(64, min(w, h) // 10)
        alpha = "if(lte(pow(max(abs(X-W/2)-(W/2-min(W,H)*0.16),0),2)+pow(max(abs(Y-H/2)-(H/2-min(W,H)*0.16),0),2),pow(min(W,H)*0.16,2)),alpha(X,Y),0)"
        logo_idx = next_input_idx
        next_input_idx += 1
        filters.append(f"[{logo_idx}:v]scale={logo_w}:{logo_w}:force_original_aspect_ratio=decrease,format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='{alpha}'[logo]")
        filters.append(f"{last}[logo]overlay=W-w-32:32[vlogo]")
        last = "[vlogo]"
    filters.append(f"{last}fade=t=out:st={max(0,out_total-0.35):.6f}:d={min(0.35,out_total):.6f}[vout]")
    audio_maps = []
    audio_graph, audio_label = audio_filter_plan(bool(audio), bool(bgm), out_total,
        float(manifest.get("bgmVolumeDb", -22 if audio else -4)))
    if audio_graph:
        filters.extend(audio_graph.split(";"))
        audio_maps = ["-map", audio_label]
    else:
        # Preserve native scene audio if present; generated scene segments have none, so use silent AAC.
        inputs += ["-f", "lavfi", "-i", f"anullsrc=channel_layout=stereo:sample_rate=48000:d={out_total:.6f}"]
        audio_maps = ["-map", f"{next_input_idx}:a"]
        next_input_idx += 1
    run(["ffmpeg", "-y", "-filter_complex_threads", "1", *inputs, "-filter_complex", ";".join(filters), "-map", "[vout]", *audio_maps, "-frames:v", str(out_frames), "-fps_mode", "cfr", "-r", str(FPS), "-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", output],
        progress.frames("encode", out_frames))
    progress.report("encode", percent=100)
    if manifest.get("heartbeat"):
        # Refuse to publish a truncated export, even if FFmpeg returned zero.
        probe = subprocess.check_output(["ffprobe", "-v", "error", "-show_entries",
            "stream=codec_type,duration,nb_frames", "-of", "json", output], timeout=30)
        streams = json.loads(probe)["streams"]
        video = next(s for s in streams if s["codec_type"] == "video")
        audio_stream = next(s for s in streams if s["codec_type"] == "audio")
        if (abs(int(video["nb_frames"]) - out_frames) > 1 or
                abs(float(video["duration"]) - out_total) > 1.1 / FPS or
                float(audio_stream["duration"]) > float(video["duration"]) + 1 / FPS):
            raise RuntimeError("MP4 duration or frame count mismatch")
    os.remove(joined)
    if manifest.get("uploadUrl"):
        progress.report("upload")
        upload(manifest["uploadUrl"], output)
    print("rendered", output, os.path.getsize(output))


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as e:
        # run() already printed the command and stderr tail.
        sys.exit(e.returncode)
