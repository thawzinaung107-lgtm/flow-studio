#!/usr/bin/env python3
"""Render an editor project to MP4 with ffmpeg.

Usage: render.py <manifest.json> <output.mp4>
Manifest: {audioUrl, logoUrl?, width, height, brandColor,
           scenes: [{start, end, narration, assetUrl, assetKind}]}
Image scenes get a slow zoom; video scenes are trimmed/looped to the scene
length. Narration is burned as ASS subtitles (Myanmar font downloaded once).
"""
import json
import os
import re
import subprocess
import sys
import unicodedata
import urllib.request

FONT_URL = "https://github.com/googlefonts/noto-fonts/raw/main/hinted/ttf/NotoSansMyanmar/NotoSansMyanmar-Regular.ttf"
BAKED_FONT_PATH = "/opt/editor/fonts/NotoSansMyanmar-Regular.ttf"
SYSTEM_FONT_PATH = "/usr/share/fonts/truetype/noto/NotoSansMyanmar-Regular.ttf"
RUNTIME_FONT_DIR = "/tmp/editor-fonts"
FONT_DIR = next((os.path.dirname(path) for path in (BAKED_FONT_PATH, SYSTEM_FONT_PATH)
                 if os.path.isfile(path)), RUNTIME_FONT_DIR)


def run(cmd):
    print("+", " ".join(cmd[:6]), "...", flush=True)
    subprocess.run(cmd, check=True)


def download(url, path):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=300) as r, open(path, "wb") as f:
        while True:
            chunk = r.read(1 << 20)
            if not chunk:
                break
            f.write(chunk)


def ensure_font():
    for path in (BAKED_FONT_PATH, SYSTEM_FONT_PATH):
        if os.path.isfile(path):
            return os.path.dirname(path)
    os.makedirs(RUNTIME_FONT_DIR, exist_ok=True)
    runtime_path = os.path.join(RUNTIME_FONT_DIR, "NotoSansMyanmar-Regular.ttf")
    if not os.path.isfile(runtime_path):
        download(FONT_URL, runtime_path)
    return RUNTIME_FONT_DIR


def ass_time(sec):
    minutes, cs = divmod(round(sec * 100), 6000)
    h, m = divmod(minutes, 60)
    return f"{h}:{m:02d}:{cs // 100:02d}.{cs % 100:02d}"


def ass_text(value):
    # Never let user text become an ASS override, line break or drawing.
    text = " ".join((value or "").split())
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


def write_captions(manifest, ass):
    w, h = manifest["width"], manifest["height"]
    # libass scales by line height. Myanmar glyphs fill about half that height.
    size = min(w, h) // (10 if h > w else 12)
    margin = w // 13
    limit = (w - 2 * margin) * 2.05 / size
    color = manifest.get("brandColor") or ""
    color = color if re.fullmatch(r"#[0-9a-fA-F]{6}", color) else "#7c3aed"
    accent = color[5:7] + color[3:5] + color[1:3]
    ink = ink_for(color)
    with open(ass, "w", encoding="utf-8") as f:
        f.write(
            "[Script Info]\nScriptType: v4.00+\nWrapStyle: 2\nScaledBorderAndShadow: yes\n"
            f"PlayResX: {w}\nPlayResY: {h}\n\n"
            "[V4+ Styles]\n"
            "Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, "
            "Bold, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV\n"
            f"Style: Default,Noto Sans Myanmar,{size},&H00FFFFFF,&H00120C09,&H90000000,"
            f"-1,1,{max(2, size//22)},1,2,{margin},{margin},{h // 7 if h > w else h // 10}\n"
            f"Style: Title,Noto Sans Myanmar,{size},&H00{ink},&H00{accent},&H00{accent},"
            f"-1,3,9,0,8,{margin},{margin},{max(h // 9, min(w, h)//8 + 42)}\n\n"
            "[Events]\nFormat: Layer, Start, End, Style, Text\n"
        )
        for scene in manifest["scenes"]:
            text = ass_text(scene.get("narration"))
            title = ass_text(scene.get("onScreenText"))
            start, end = scene["start"], scene["end"]
            if title and title.strip(" ။၊.…!?") != text.strip(" ။၊.…!?"):
                for a, b, page in caption_pages(title, limit, start, end):
                    f.write(f"Dialogue: 1,{ass_time(a)},{ass_time(b)},Title,{page}\n")
            for a, b, page in caption_pages(text, limit, start, end):
                f.write(f"Dialogue: 0,{ass_time(a)},{ass_time(b)},Default,{page}\n")


def caption_filter(path, fonts_dir=FONT_DIR):
    # The generic subtitles filter can use simple shaping even with HarfBuzz
    # installed. Myanmar requires reordering before drawing vowels and medials.
    return f"ass=filename={path}:shaping=complex:fontsdir={fonts_dir}"


def main():
    manifest = json.load(open(sys.argv[1]))
    output = sys.argv[2]
    w, h = manifest["width"], manifest["height"]
    work = "/tmp/render"
    os.makedirs(work, exist_ok=True)

    try:
        font_dir = ensure_font()
    except Exception as e:  # subtitles fall back to a system font
        font_dir = FONT_DIR
        print("font download failed", e)

    audio = f"{work}/audio"
    download(manifest["audioUrl"], audio)
    logo = None
    if manifest.get("logoUrl"):
        logo = f"{work}/logo"
        download(manifest["logoUrl"], logo)

    segments = []
    scenes = manifest["scenes"]
    duration = manifest.get("duration") or scenes[-1]["end"]
    previous_frame = 0
    for i, scene in enumerate(scenes):
        # Round absolute boundaries so frame errors cannot accumulate across cuts.
        end = scenes[i+1]["start"] if i+1 < len(scenes) else duration
        boundary = max(previous_frame + 1, round(end * 30))
        frames = boundary - previous_frame
        previous_frame = boundary
        asset = f"{work}/asset{i}"
        download(scene["assetUrl"], asset)
        seg = f"{work}/seg{i}.mp4"
        if scene["assetKind"] == "video":
            vf = (
                f"scale={w}:{h}:force_original_aspect_ratio=increase,"
                f"crop={w}:{h},fps=30,setsar=1"
            )
            run(["ffmpeg", "-y", "-stream_loop", "-1", "-i", asset, "-frames:v", str(frames),
                 "-vf", vf, "-an", "-c:v", "libx264", "-preset", "veryfast",
                 "-pix_fmt", "yuv420p", seg])
        else:
            vf = (
                f"scale={w * 2}:{h * 2}:force_original_aspect_ratio=increase,"
                f"crop={w * 2}:{h * 2},"
                f"zoompan=z='1+0.04*(1-cos(PI*on/{max(1, frames - 1)}))':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d={frames}:s={w}x{h}:fps=30,setsar=1"
            )
            run(["ffmpeg", "-y", "-loop", "1", "-i", asset, "-frames:v", str(frames),
                 "-vf", vf, "-an", "-c:v", "libx264", "-preset", "veryfast",
                 "-pix_fmt", "yuv420p", seg])
        segments.append(seg)

    concat = f"{work}/concat.txt"
    with open(concat, "w") as f:
        for seg in segments:
            f.write(f"file '{seg}'\n")
    joined = f"{work}/joined.mp4"
    run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", concat,
         "-c", "copy", joined])

    # ASS subtitles from narration, timed per scene.
    ass = f"{work}/subs.ass"
    write_captions(manifest, ass)

    inputs = ["-i", joined, "-i", audio]
    filters = [f"[0:v]{caption_filter(ass, font_dir)},tpad=stop_mode=clone:stop_duration=1[v0]"]
    last = "[v0]"
    if logo:
        inputs += ["-i", logo]
        logo_w = max(64, min(w, h) // 10)
        filters.append(f"[2:v]scale={logo_w}:{logo_w}:force_original_aspect_ratio=decrease[logo]")
        filters.append(f"{last}[logo]overlay=W-w-24:24[vout]")
        last = "[vout]"
    run(["ffmpeg", "-y", *inputs,
         "-filter_complex", ";".join(filters),
         "-map", last, "-map", "1:a",
         "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
         "-c:a", "aac", "-b:a", "160k", "-shortest", "-movflags", "+faststart", output])
    if manifest.get("uploadUrl"):
        upload(manifest["uploadUrl"], output)
    print("rendered", output, os.path.getsize(output))


if __name__ == "__main__":
    main()
