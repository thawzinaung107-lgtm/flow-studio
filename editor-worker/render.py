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
import urllib.request

FONT_URL = "https://github.com/googlefonts/noto-fonts/raw/main/hinted/ttf/NotoSansMyanmar/NotoSansMyanmar-Regular.ttf"
FONT_PATH = "/tmp/NotoSansMyanmar-Regular.ttf"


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


def main():
    manifest = json.load(open(sys.argv[1]))
    output = sys.argv[2]
    w, h = manifest["width"], manifest["height"]
    work = "/tmp/render"
    os.makedirs(work, exist_ok=True)

    if not os.path.exists(FONT_PATH) and not os.path.exists("/usr/share/fonts/truetype/noto/NotoSansMyanmar-Regular.ttf"):
        try:
            download(FONT_URL, FONT_PATH)
        except Exception as e:  # subtitles fall back to a system font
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
                f"zoompan=z='min(zoom+0.0012,1.25)':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d={frames}:s={w}x{h}:fps=30,setsar=1"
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
    font_size = max(28, h // 28)
    color = manifest.get("brandColor", "")
    color = color if re.fullmatch(r"#[0-9a-fA-F]{6}", color) else "#7c3aed"
    accent = color[5:7] + color[3:5] + color[1:3]
    with open(ass, "w", encoding="utf-8") as f:
        f.write(
            "[Script Info]\nScriptType: v4.00+\n"
            f"PlayResX: {w}\nPlayResY: {h}\n\n"
            "[V4+ Styles]\n"
            "Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, "
            "Bold, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV\n"
            f"Style: Default,Noto Sans Myanmar,{font_size},&H00FFFFFF,&H00000000,&H64000000,"
            f"0,1,2,0,2,{w // 12},{w // 12},{h // 14}\n\n"
            f"Style: Title,Noto Sans Myanmar,{font_size},&H00FFFFFF,&H00{accent},&H64000000,"
            f"1,3,5,0,8,{w // 12},{w // 12},{h // 7}\n\n"
            "[Events]\n"
            "Format: Layer, Start, End, Style, Text\n"
        )
        for scene in manifest["scenes"]:
            text = ass_text(scene.get("narration"))
            title = ass_text(scene.get("onScreenText"))
            if title and title != text:
                f.write(f"Dialogue: 1,{ass_time(scene['start'])},{ass_time(scene['end'])},Title,{title}\n")
            if text:
                f.write(
                    f"Dialogue: 0,{ass_time(scene['start'])},{ass_time(scene['end'])},"
                    f"Default,{text}\n"
                )

    inputs = ["-i", joined, "-i", audio]
    filters = [f"[0:v]subtitles={ass}:fontsdir=/tmp,tpad=stop_mode=clone:stop_duration=1[v0]"]
    last = "[v0]"
    if logo:
        inputs += ["-i", logo]
        logo_w = max(64, w // 8)
        filters.append(f"[2:v]scale={logo_w}:-1[logo]")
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
