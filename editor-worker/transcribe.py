#!/usr/bin/env python3
"""Transcribe a voice-over inside a Docker sandbox.

Usage: transcribe.py <audio-url> <output-json-path> [language]

Downloads the audio from a short-lived signed URL, cuts it at pauses into
short pieces (Burmese fine-tunes are most accurate on <=15s pieces), runs
faster-whisper with the Burmese fine-tuned model baked into the image, and
writes {"language", "duration", "segments": [{"start","end","text"}]} JSON.
"""
import json
from bisect import bisect_right
import os
import subprocess
import sys
import urllib.request

MODEL_DIR = os.environ.get("WHISPER_MODEL_DIR", "/opt/whisper-model")
MAX_PIECE_SECONDS = 15.0


def download(url: str, dest: str) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": "flow-studio-editor-worker/1.0"})
    with urllib.request.urlopen(req, timeout=300) as res, open(dest, "wb") as fh:
        while True:
            chunk = res.read(1024 * 1024)
            if not chunk:
                break
            fh.write(chunk)


def probe_duration(path: str) -> float:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", path],
        capture_output=True, text=True, check=True,
    )
    return float(json.loads(out.stdout)["format"]["duration"])


def piece_boundaries(duration: float, pauses: list[float]) -> list[float]:
    """Prefer a pause before the limit. Bound continuous speech and keep the tail."""
    bounds = [0.0]
    while duration - bounds[-1] > MAX_PIECE_SECONDS:
        limit = min(bounds[-1] + MAX_PIECE_SECONDS, duration - 0.5)
        i = bisect_right(pauses, limit) - 1
        cut = pauses[i] if i >= 0 and pauses[i] >= bounds[-1] + 1 else limit
        bounds.append(cut)
    return [*bounds, duration]


def split_on_pauses(path: str, workdir: str) -> list[tuple[float, str]]:
    """Cut at silences into pieces of at most MAX_PIECE_SECONDS using ffmpeg."""
    duration = probe_duration(path)
    if duration <= MAX_PIECE_SECONDS:
        return [(0.0, path)]
    # Find silence boundaries, then greedily pack into <=15s pieces.
    proc = subprocess.run(
        ["ffmpeg", "-i", path, "-af", "silencedetect=noise=-35dB:d=0.4", "-f", "null", "-"],
        capture_output=True, text=True,
    )
    cuts = []
    for line in proc.stderr.splitlines():
        if "silence_end:" in line:
            try:
                # Keep both sides away from the first phoneme after the pause.
                end, length = line.split("silence_end:")[1].split("|")
                cuts.append(float(end) - float(length.split("silence_duration:")[1]) / 2)
            except (ValueError, IndexError):
                pass
    bounds = piece_boundaries(duration, cuts)
    pieces = []
    for i in range(len(bounds) - 1):
        start, end = bounds[i], bounds[i + 1]
        piece = os.path.join(workdir, f"piece-{i:03d}.wav")
        subprocess.run(
            ["ffmpeg", "-y", "-v", "error", "-ss", str(start), "-to", str(end),
             "-i", path, "-ar", "16000", "-ac", "1", piece],
            check=True,
        )
        pieces.append((start, piece))
    return pieces or [(0.0, path)]


def main() -> int:
    if len(sys.argv) < 3:
        print("usage: transcribe.py <audio-url> <output-json> [language]", file=sys.stderr)
        return 2
    url, output = sys.argv[1], sys.argv[2]
    language = sys.argv[3] if len(sys.argv) > 3 else "my"

    from faster_whisper import WhisperModel

    workdir = "/tmp/editor-work"
    os.makedirs(workdir, exist_ok=True)
    audio_path = os.path.join(workdir, "voice-over")
    download(url, audio_path)
    duration = probe_duration(audio_path)

    model = WhisperModel(MODEL_DIR, device="cpu", compute_type="int8", cpu_threads=os.cpu_count() or 4)
    segments = []
    for offset, piece in split_on_pauses(audio_path, workdir):
        piece_segments, _info = model.transcribe(
            piece,
            language=language,
            beam_size=5,
            vad_filter=True,
            condition_on_previous_text=False,
            word_timestamps=False,
        )
        for seg in piece_segments:
            text = seg.text.strip()
            if text:
                segments.append({
                    "start": round(offset + seg.start, 2),
                    "end": round(offset + seg.end, 2),
                    "text": text,
                })
    segments.sort(key=lambda s: s["start"])
    result = {"language": language, "duration": round(duration, 2), "segments": segments}
    with open(output, "w", encoding="utf-8") as fh:
        json.dump(result, fh, ensure_ascii=False)
    print(json.dumps({"ok": True, "segments": len(segments), "duration": result["duration"]}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
