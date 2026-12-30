import shutil
import json
import math
import re
import sys
import subprocess
import tempfile
import unittest
import unicodedata
from contextlib import redirect_stderr
from io import StringIO
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from unittest.mock import patch

from render import (ass_text, caption_filter, caption_pages, ink_for, write_captions,
                    ensure_font, timed_caption_pages, motion_filter, scene_plan, join_scenes,
                    audio_duration, run, FPS, OVERLAP, Progress, audio_filter_plan,
                    rescale_scenes_to_duration, rounded_rect_ass, units, TITLE_EM_FACTOR)
from transcribe import piece_boundaries


class EditorTests(unittest.TestCase):
    def test_audio_matrix_filters(self):
        both, label = audio_filter_plan(True, True, 12, -22)
        self.assertEqual(label, "[aout]")
        self.assertIn("amix=inputs=2:duration=first:dropout_transition=2:normalize=0", both)
        self.assertIn("volume=-22.0dB", both)
        self.assertIn("afade=t=in:st=0:d=1", both)
        self.assertIn("afade=t=out:st=10.000000:d=2", both)
        voice, _ = audio_filter_plan(True, False, 8)
        self.assertNotIn("amix", voice)
        self.assertIn("atrim=duration=8.000000", voice)
        music, _ = audio_filter_plan(False, True, 8, -4)
        self.assertIn("volume=-4.0dB", music)
        silent, mode = audio_filter_plan(False, False, 8)
        self.assertIsNone(silent)
        self.assertEqual(mode, "silent")

    def test_scene_frames_are_exact_at_30fps(self):
        scenes = [{"start": 0, "end": 1.1}, {"start": 1.1, "end": 2.37}, {"start": 2.37, "end": 4.0}]
        lengths, _ = scene_plan(scenes, 4.0)
        self.assertEqual(sum(lengths), round(4.0 * 30))

    def test_rescale_preserves_proportions_and_only_shortens_significant_drift(self):
        scenes = [{"start": 0, "end": 7, "motion": "pan left"},
                  {"start": 7, "end": 20}, {"start": 20, "end": 30}]
        scaled = rescale_scenes_to_duration(scenes, 25.81)
        self.assertEqual(scaled[0]["motion"], "pan left")
        self.assertEqual(scaled[0]["start"], 0)
        self.assertEqual(scaled[-1]["end"], 25.81)
        for i in (1, 2):
            self.assertEqual(scaled[i]["start"], scaled[i-1]["end"])
            self.assertAlmostEqual(scaled[i]["start"], scenes[i]["start"] * 25.81 / 30)
        self.assertEqual(scenes[-1]["end"], 30)
        for target in (29.85, 29.9, 30, 31, 0, -1, None, "bad", float("nan"), float("inf"), 0.09):
            with self.subTest(target=target):
                self.assertIs(rescale_scenes_to_duration(scenes, target), scenes)
        self.assertEqual(rescale_scenes_to_duration(scenes, 29.849)[-1]["end"], 29.849)
        for invalid in ([], [{}], [{"start": 0, "end": float("inf")}],
                        [{"start": 0, "end": 4}, {"start": 4, "end": 3}]):
            self.assertIs(rescale_scenes_to_duration(invalid, 2), invalid)

    def test_rescale_reserves_frames_and_redistributes_remaining_time(self):
        bounds = [0, 0.01, 10.01, 30.01, 30.02]
        scenes = [{"start": a, "end": b} for a, b in zip(bounds, bounds[1:])]
        for target in (1, len(scenes) / FPS):
            scaled = rescale_scenes_to_duration(scenes, target)
            self.assertEqual(scaled[0]["start"], 0)
            self.assertEqual(scaled[-1]["end"], target)
            for left, right in zip(scaled, scaled[1:]):
                self.assertEqual(left["end"], right["start"])
            lengths = [s["end"] - s["start"] for s in scaled]
            self.assertGreaterEqual(min(lengths), 1 / FPS - 1e-12)
            self.assertAlmostEqual(lengths[0], 1 / FPS)
            self.assertAlmostEqual(lengths[-1], 1 / FPS)
            if target == 1:
                self.assertAlmostEqual(lengths[2], 2 * lengths[1])
            frames, _ = scene_plan(scaled, target)
            self.assertEqual(sum(frames), round(target * FPS))
            self.assertGreaterEqual(min(frames), 1)

    def test_myanmar_ascii_caption_keeps_digits_punctuation(self):
        text = ass_text("မြန်မာ 123: 45, - ABC.")
        self.assertIn("123: 45, - ABC.", text)
        pages = list(caption_pages(text, 80, 0, 4))
        self.assertTrue(pages)
        self.assertIn("မြန်မာ", "".join(page for _, _, page in pages))

    @unittest.skipUnless(shutil.which("ffmpeg"), "requires ffmpeg")
    def test_truncated_png_cannot_loop_or_silently_replace_a_scene(self):
        import render
        with tempfile.TemporaryDirectory() as d:
            source = Path(d) / "valid.png"
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                            "testsrc2=s=128x192", "-frames:v", "1", "-threads", "1", str(source)], check=True)
            bad = Path(d) / "scene"
            bad.write_bytes(source.read_bytes()[:100])
            progress = Progress({"scenes": [{}] * 15})
            with self.assertRaises(SystemExit) as error:
                render.load_still({}, str(bad), 15, progress)
            self.assertEqual(error.exception.code, 42)
            render.load_still({"thumbnailUrl":source.as_uri()}, str(bad), 15, progress)
            self.assertEqual(progress.recovered, [{"scene":15,"source":"thumbnail","reason":"truncated PNG"}])
            self.assertTrue(render.verify_image(str(bad)))

    def test_worker_liveness_is_separate_from_frame_progress(self):
        with tempfile.TemporaryDirectory() as d, patch("render.threading.Thread") as thread:
            path = Path(d) / "live.json"
            p = Progress({"progressPath": str(path), "heartbeat": True, "scenes": [{}]})
            thread.return_value.start.assert_called_once()
            with patch("render.time.time", return_value=10):
                p.report("scene", 1, 5)
            with patch("render.time.time", return_value=20):
                p._write()
            self.assertEqual(json.loads(path.read_text()), dict(
                stage="scene", scene=1, total=1, percent=5, heartbeat=20000, activity=10000))

    def test_progress_atomic_and_optional(self):
        self.assertIsNone(Progress({"scenes": []}).frames("encode", 30))
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "progress.json"
            progress = Progress({"progressPath": str(path), "scenes": [{}, {}]})
            progress.report("join")
            with patch("render.os.replace", side_effect=OSError("read only")):
                progress.frames("encode", 60)(15)
            self.assertEqual(list(Path(d).iterdir()), [path])
            self.assertEqual(json.loads(path.read_text()),
                             dict(stage="join", scene=0, total=2, percent=None))
            progress.frames("encode", 60)(61)
            self.assertEqual(json.loads(path.read_text())["percent"], 100)

    @unittest.skipUnless(shutil.which("ffmpeg"), "requires ffmpeg")
    def test_scene_progress_uses_reported_frames(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "progress.json"
            progress = Progress({"progressPath": str(path), "scenes": [{}, {}]})
            run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=blue:s=64x64",
                 "-frames:v", "5", "-f", "null", "-"], progress.frames("scene", 20, 2))
            self.assertEqual(json.loads(path.read_text()),
                             dict(stage="scene", scene=2, total=2, percent=25))

    def test_audio_probe_fallback(self):
        for value in ("N/A", "", "nan", "inf", "-1", "0"):
            with self.subTest(value=value), patch("render.subprocess.check_output", return_value=value):
                self.assertEqual(audio_duration("audio", 12.5), 12.5)
        for error in (OSError("missing"), subprocess.CalledProcessError(1, "ffprobe")):
            with self.subTest(error=error), patch("render.subprocess.check_output", side_effect=error):
                self.assertEqual(audio_duration("audio", 12.5), 12.5)
        with patch("render.subprocess.check_output", return_value="13.25\n"):
            self.assertEqual(audio_duration("audio", 12.5), 13.25)

    def test_run_reports_failure_tail(self):
        output = StringIO()
        with redirect_stderr(output), self.assertRaises(subprocess.CalledProcessError):
            run(["python3", "-c", "import sys; sys.stderr.write('a'*2000+'LAST ERROR'); sys.exit(7)"])
        self.assertIn("Command failed:", output.getvalue())
        self.assertIn("LAST ERROR", output.getvalue())
        self.assertNotIn("a" * 1600, output.getvalue())

    @unittest.skipUnless(shutil.which("ffmpeg"), "requires ffmpeg")
    def test_ffmpeg_failure_exits_without_traceback(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            audio, image = root / "audio.wav", root / "invalid.png"
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=duration=1", str(audio)], check=True)
            image.write_text("invalid image data")
            source = root / "manifest.json"
            source.write_text(json.dumps({"width": 160, "height": 120, "duration": 1,
                "audioUrl": audio.as_uri(), "scenes": [{"start": 0, "end": 1,
                "narration": "", "assetUrl": image.as_uri(), "assetKind": "image"}]}))
            result = subprocess.run(["python3", str(Path(__file__).with_name("render.py")), str(source), str(root / "output.mp4")], capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Command failed:", result.stderr)
            self.assertNotIn("Traceback", result.stderr)

    def test_caption_windows_and_normalization(self):
        self.assertEqual(ass_text("၁၅၀,၀၀၀: 123 → ‘x’\u200b\u200d"), "၁၅၀,၀၀၀: 123 - 'x'\u200d")
        segments = [{"start": 1, "end": 2}, {"start": 5, "end": 8}, {"start": None, "end": 9}]
        pages = list(timed_caption_pages("word " * 40, 10, 0, 10, segments))
        self.assertGreater(len(pages), 2)
        self.assertEqual(pages[0][0], 1)
        self.assertEqual(pages[-1][1], 8)
        for i, (a, b, _) in enumerate(pages):
            self.assertTrue(0 <= a < b <= 10)
            if i:
                self.assertGreaterEqual(a, pages[i-1][1])

    def test_motion_variety(self):
        filters = [motion_filter(160, 90, 60, i) for i in range(4)]
        self.assertEqual(len(set(filters)), 4)
        self.assertEqual(motion_filter(160, 90, 60, 0, "pan right"), filters[1])
        self.assertNotEqual(motion_filter(160, 90, 60, 0, "tilt up"), filters[0])

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "requires ffmpeg")
    def test_chunked_transitions_frame_count(self):
        with tempfile.TemporaryDirectory() as d:
            scenes = [{"start": i * 1.3, "end": (i+1)*1.3} for i in range(8)]
            lengths, transitions = scene_plan(scenes, 10.4)
            segments = []
            for i, frames in enumerate(lengths):
                path = str(Path(d) / f"{i}.mp4")
                extra = OVERLAP if i < len(transitions) and transitions[i] else 0
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=red:s=64x64:r=30", "-frames:v", str(frames+extra), "-c:v", "libx264", "-pix_fmt", "yuv420p", path], check=True)
                segments.append(path)
            import render
            original_run = render.run
            commands = []
            def record(cmd):
                commands.append(cmd)
                original_run(cmd)
            with patch("render.run", side_effect=record):
                joined = join_scenes(segments, lengths, transitions, d)
            frames = subprocess.check_output(["ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", joined], text=True)
            self.assertEqual(int(frames), sum(lengths))
            self.assertTrue(all(cmd.count("-i") <= 2 for cmd in commands))
            self.assertTrue(all("format=yuv420p,setsar=1,settb=1/30,setpts=N/30/TB,fps=30" in cmd[cmd.index("-filter_complex")+1] for cmd in commands))
            self.assertEqual(len(commands), len(segments) - 1)
            self.assertTrue(all("xfade=" in cmd[cmd.index("-filter_complex")+1] for cmd in commands))
            self.assertEqual(sorted(p.name for p in Path(d).glob("*.mp4")), [Path(joined).name])

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "requires ffmpeg")
    def test_mixed_cuts_and_crossfades(self):
        with tempfile.TemporaryDirectory() as d:
            starts = [0, 1.3, 2.6, 3.2, 4.5, 5.8, 7.1]
            scenes = [{"start": start} for start in starts]
            lengths, transitions = scene_plan(scenes, 8.4)
            sources = [str(Path(d) / "full.jpg"), str(Path(d) / "limited.png")]
            for source in sources:
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=blue:s=64x64", "-frames:v", "1", "-threads", "1", source], check=True)
            segments = []
            for i, frames in enumerate(lengths):
                path = str(Path(d) / f"{i}.mp4")
                extra = OVERLAP if i < len(transitions) and transitions[i] else 0
                pixel = "yuvj420p" if i % 2 == 0 else "yuv420p"
                color_range = "pc" if i % 2 == 0 else "tv"
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-loop", "1", "-framerate", "30", "-i", sources[i % 2], "-frames:v", str(frames + extra), "-c:v", "libx264", "-pix_fmt", pixel, "-color_range", color_range, path], check=True)
                segments.append(path)
            joined = join_scenes(segments, lengths, transitions, d)
            frames = subprocess.check_output(["ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", joined], text=True)
            self.assertEqual(int(frames), sum(lengths))
            self.assertEqual(sorted(p.name for p in Path(d).glob("*.mp4")), [Path(joined).name])

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "requires ffmpeg")
    def test_crossfade_failure_falls_back_to_frame_accurate_cuts(self):
        import render
        with tempfile.TemporaryDirectory() as d:
            lengths = [39, 39, 39, 39, 39]
            transitions = [True] * 4
            segments = []
            for i, frames in enumerate(lengths):
                path = str(Path(d) / f"{i}.mp4")
                extra = OVERLAP if i < len(transitions) else 0
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color={'red' if i % 2 == 0 else 'blue'}:s=64x64:r=30", "-frames:v", str(frames + extra), "-c:v", "libx264", "-pix_fmt", "yuv420p", path], check=True)
                segments.append(path)
            original = render.run
            attempted = []
            def failing_crossfade(cmd):
                effect = cmd[cmd.index("-filter_complex")+1]
                attempted.append(effect)
                if "xfade=" in effect:
                    raise subprocess.CalledProcessError(234, cmd)
                original(cmd)
            with patch("render.run", side_effect=failing_crossfade):
                joined = join_scenes(segments, lengths, transitions, d)
            frames = subprocess.check_output(["ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", joined], text=True)
            self.assertEqual(int(frames), sum(lengths))
            self.assertTrue(any("xfade=" in f for f in attempted))
            self.assertTrue(any("trim=end_frame=" in f for f in attempted))
            self.assertEqual(sorted(p.name for p in Path(d).glob("*.mp4")), [Path(joined).name])

    def test_join_failure_preserves_inputs(self):
        with tempfile.TemporaryDirectory() as d:
            paths = [str(Path(d) / f"{i}.mp4") for i in range(2)]
            for path in paths:
                Path(path).touch()
            with patch("render.run", side_effect=subprocess.CalledProcessError(1, "ffmpeg")):
                with self.assertRaises(subprocess.CalledProcessError):
                    join_scenes(paths, [40, 40], [True], d)
            self.assertTrue(all(Path(path).exists() for path in paths))

    def render_timing(self, root, cut, end, voice=None, segments=None):
        scenes = []
        for start, stop, color, text in [(0, cut, 0, "first"), (cut, end, 255, "last")]:
            image = root / f"{text}.ppm"
            image.write_bytes(b"P6\n64 64\n255\n" + bytes([color]) * (64 * 64 * 3))
            scenes.append({"start": start, "end": stop, "narration": text, "onScreenText": "title",
                           "assetUrl": image.as_uri(), "assetKind": "image"})
        manifest = {"width": 160, "height": 120, "duration": end, "scenes": scenes,
                    "transcriptSegments": segments, "heartbeat": True}
        if voice is not None:
            audio = root / "voice.wav"
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"sine=duration={voice}",
                            str(audio)], check=True)
            manifest["audioUrl"] = audio.as_uri()
        source, output = root / "manifest.json", root / "output.mp4"
        source.write_text(json.dumps(manifest))
        result = subprocess.run([sys.executable, str(Path(__file__).with_name("render.py")),
                                 str(source), str(output)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr[-4000:])
        streams = json.loads(subprocess.check_output([
            "ffprobe", "-v", "error", "-show_entries", "stream=codec_type,duration", "-of", "json", str(output)
        ]))["streams"]
        durations = {s["codec_type"]: float(s["duration"]) for s in streams}
        return output, durations, Path("/tmp/render/subs.ass").read_text()

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "requires ffmpeg")
    def test_short_voiceover_retimes_cuts_captions_and_titles_before_hold(self):
        with tempfile.TemporaryDirectory() as d:
            output, durations, captions = self.render_timing(Path(d), 10, 30, 6)
            self.assertIn("0:00:00.00,0:00:02.00,Default,first", captions)
            self.assertIn("0:00:02.00,0:00:06.00,Default,last", captions)
            self.assertIn(r"Dialogue: 2,0:00:02.00,0:00:06.00,Title,{\an5\pos(80,68)}title", captions)
            self.assertAlmostEqual(durations["video"], 6.5, delta=1 / FPS)
            self.assertAlmostEqual(durations["audio"], 6, delta=0.04)
            self.assertLess(durations["video"] - durations["audio"], 0.6)
            # Sample outside the text and crossfade to check the actual cut, not just the ASS.
            for time, expected in [(1.9, 0), (2.5, 255)]:
                pixels = subprocess.check_output([
                    "ffmpeg", "-v", "error", "-ss", str(time), "-i", str(output), "-vf", "crop=4:4:0:0",
                    "-frames:v", "1", "-pix_fmt", "gray", "-f", "rawvideo", "-"])
                self.assertAlmostEqual(pixels[0], expected, delta=5)
            silence = subprocess.run([
                "ffmpeg", "-hide_banner", "-i", str(output), "-vn", "-af", "silencedetect=n=-50dB:d=1",
                "-f", "null", "-"], check=True, capture_output=True, text=True)
            self.assertNotIn("silence_start", silence.stderr)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "requires ffmpeg")
    def test_render_preserves_longer_voice_no_voice_and_explicit_transcript_times(self):
        for voice, segments, duration, last_caption in [
            (None, [], 3.5, "0:00:01.00,0:00:03.00"),
            (3.6, [], 4.1, "0:00:01.00,0:00:03.00"),
            (2.85, [], 3.5, "0:00:01.00,0:00:03.00"),
            (1.5, [{"start": 2.1, "end": 2.8}], 3.5, "0:00:02.10,0:00:02.80"),
            (1.5, [{"start": 0.7, "end": 1.4}], 2, "0:00:00.70,0:00:01.40"),
        ]:
            with self.subTest(voice=voice, segments=segments), tempfile.TemporaryDirectory() as d:
                _, durations, captions = self.render_timing(Path(d), 1, 3, voice, segments)
                self.assertAlmostEqual(durations["video"], duration, delta=1 / FPS)
                self.assertIn(f"{last_caption},Default,last", captions)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "requires ffmpeg")
    def test_end_to_end_audio_hold_and_logo(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            audio, image, logo = (root / name for name in ("audio.wav", "image.png", "logo.png"))
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=duration=2.8", str(audio)], check=True)
            for path, color in [(image, "blue"), (logo, "red")]:
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color={color}:s=100x100", "-frames:v", "1", "-threads", "1", str(path)], check=True)
            manifest = {"width": 160, "height": 120, "duration": 2.6, "audioUrl": audio.as_uri(), "logoUrl": logo.as_uri(),
                        "scenes": [{"start": 0, "end": 1.3, "narration": "မြန်မာ ၁၅၀,၀၀၀: 123 →",
                                    "assetUrl": image.as_uri(), "assetKind": "image"},
                                   {"start": 1.3, "end": 2.6, "narration": "end", "assetUrl": image.as_uri(), "assetKind": "image"}]}
            source, output = root / "manifest.json", root / "output.mp4"
            progress = root / "progress.json"
            manifest["progressPath"] = str(progress)
            source.write_text(json.dumps(manifest))
            result = subprocess.run(["python3", str(Path(__file__).with_name("render.py")), str(source), str(output)], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr[-4000:])
            self.assertEqual(json.loads(progress.read_text()),
                             dict(stage="encode", scene=0, total=2, percent=100))
            self.assertNotIn("failed to find any fallback", result.stderr.lower())
            self.assertIn("NotoSans-Bold", result.stderr)
            streams = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,duration", "-of", "json", str(output)]))["streams"]
            video = next(float(s["duration"]) for s in streams if s["codec_type"] == "video")
            sound = next(float(s["duration"]) for s in streams if s["codec_type"] == "audio")
            self.assertGreaterEqual(video, 3.3 - 0.04)
            self.assertGreaterEqual(sound, 2.8 - 0.04)
            self.assertFalse(Path("/tmp/render/asset0").exists())
            self.assertFalse(Path("/tmp/render/asset1").exists())
            self.assertFalse(Path("/tmp/render/join-0-0.mp4").exists())

    @unittest.skipUnless(shutil.which("ffmpeg"), "requires the editor worker's ffmpeg")
    def test_burmese_shaping_in_rendered_pixels(self):
        ensure_font()
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "test.ass"
            write_captions({
                "width": 540, "height": 960,
                "scenes": [{"start": 0, "end": 2, "narration": "မြန်မာနိုင်ငံ ၁၅၀,၀၀၀: 123 → ကြည့်ပါ။",
                            "onScreenText": "မြေပုံ"}],
            }, path)

            def frame(effect):
                return subprocess.check_output([
                    "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=s=540x960",
                    "-vf", effect, "-frames:v", "1", "-pix_fmt", "gray", "-f", "rawvideo", "-",
                ])

            # Catch missing font support as well as a silent fallback to simple shaping.
            actual = frame(caption_filter(path))
            self.assertEqual(actual, frame(f"ass={path}:shaping=complex"))
            self.assertNotEqual(actual, frame(f"ass={path}:shaping=simple"))

    def test_pauses_before_limit_and_continuous_speech(self):
        self.assertEqual(piece_boundaries(38, [2, 14, 17, 28, 32]), [0, 14, 28, 38])
        for duration in [5, 15, 15.05, 29, 60.1, 100]:
            bounds = piece_boundaries(duration, [])
            self.assertEqual(bounds[-1], duration)
            self.assertTrue(all(0 < b-a <= 15 for a, b in zip(bounds, bounds[1:])))

    def test_rounded_rect_geometry_and_radius_clamp(self):
        path = rounded_rect_ass(100, 60, 10).split()
        self.assertEqual([float(x) if x not in ("m", "l", "b") else x for x in path], [
            "m", 10, 0, "l", 90, 0, "b", 95.5228475, 0, 100, 4.4771525, 100, 10,
            "l", 100, 50, "b", 100, 55.5228475, 95.5228475, 60, 90, 60,
            "l", 10, 60, "b", 4.4771525, 60, 0, 55.5228475, 0, 50,
            "l", 0, 10, "b", 0, 4.4771525, 4.4771525, 0, 10, 0,
        ])
        for w, h in ((43, 100), (100, 43)):
            self.assertEqual(rounded_rect_ass(w, h, 50), rounded_rect_ass(w, h, 10))

    def test_title_pill_styles_geometry_and_timing(self):
        # At 540x960 the title is 45px with 24px horizontal and 10px vertical padding.
        cases = [
            ("၅:၃၀ နေထွက်ချိန်", 364, 67),
            ("နှစ် ၁,၀၀၀ ကျော် သမိုင်း", 458, 67),
            (r"ABCDEFGHIJKL\N123456789", 434, 114),
        ]
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "test.ass"
            write_captions({
                "width": 540, "height": 960, "brandColor": "#123456",
                "scenes": [{"start": i, "end": i + 1, "narration": "Bottom 123",
                            "onScreenText": page.replace(r"\N", " ")}
                           for i, (page, _, _) in enumerate(cases)],
            }, path)
            styles = {}
            events = []
            for line in path.read_text().splitlines():
                kind, _, value = line.partition(": ")
                if kind == "Format":
                    fields = value.split(", ")
                elif kind == "Style":
                    style = dict(zip(fields, value.split(","), strict=True))
                    styles[style["Name"]] = style
                elif kind == "Dialogue":
                    events.append(dict(zip(fields, value.split(",", len(fields) - 1), strict=True)))

        for name, expected in {
            "Title": dict(BorderStyle="1", Outline="2", Shadow="0", Alignment="5",
                          BackColour="&H00000000", PrimaryColour="&H00563412", Fontsize="45"),
            "TitleBg": dict(BorderStyle="1", PrimaryColour="&H54101014", OutlineColour="&H38FFFFFF",
                            Outline="1.5", Shadow="0", Alignment="7", MarginL="0", MarginR="0", MarginV="0"),
            "Default": dict(BorderStyle="1", Outline="2", Shadow="1", Alignment="2",
                            MarginL="41", MarginR="41", MarginV="137", Fontsize="54"),
        }.items():
            for field, value in expected.items():
                self.assertEqual(styles[name][field], value, (name, field))

        self.assertEqual(len(events), 3 * len(cases))
        for i, (page, width, height) in enumerate(cases):
            times = dict(Start=f"0:00:0{i}.00", End=f"0:00:0{i+1}.00")
            x, cy = (540 - width) // 2, 137 + height // 2
            drawing = rounded_rect_ass(width, height, 12)
            self.assertEqual(events[i*3:i*3+3], [
                dict(times, Layer="1", Style="TitleBg", Text=rf"{{\an7\pos({x},137)\p1}}{drawing}{{\p0}}"),
                dict(times, Layer="2", Style="Title", Text=rf"{{\an5\pos(270,{cy})}}{page}"),
                dict(times, Layer="0", Style="Default", Text="Bottom 123"),
            ])

    @unittest.skipUnless(shutil.which("ffmpeg"), "requires the editor worker's ffmpeg")
    def test_title_pill_rendered_pixels(self):
        titles = ["၅:၃၀ နေထွက်ချိန်", "နှစ် ၁,၀၀၀ ကျော် သမိုင်း", "ABCDEFGHIJKL 123456789"]
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "titles.ass"
            write_captions({
                "width": 540, "height": 960,
                "scenes": [{"start": i, "end": i + 1, "onScreenText": title}
                           for i, title in enumerate(titles)],
            }, path)
            result = subprocess.run([
                "ffmpeg", "-hide_banner", "-f", "lavfi", "-i", "color=gray:s=540x960:r=1",
                "-vf", caption_filter(path, ensure_font()), "-frames:v", str(len(titles)),
                "-pix_fmt", "gray", "-f", "rawvideo", "-",
            ], check=True, capture_output=True)
        self.assertNotIn(b"failed to find any fallback", result.stderr.lower())
        self.assertIn(b"NotoSansMyanmar", result.stderr)
        stride = 540 * 960
        for i, (x, height) in enumerate([(88, 67), (41, 67), (53, 114)]):
            frame = memoryview(result.stdout)[i*stride:(i+1)*stride]
            # Rounded corner leaves the source visible; just inside it is the dark fill.
            self.assertAlmostEqual(frame[137*540 + x], 128, delta=3)
            self.assertLess(frame[147*540 + x + 10], 80)
            for y in range(147, 137 + height - 10, 47):
                self.assertGreater(max(frame[y*540:(y+47)*540]), 220, titles[i])

    def test_portrait_title_wrap_and_fit(self):
        # At 1080x1920 the base size is 91px, with 50px padding on each side.
        self.assertEqual(TITLE_EM_FACTOR, 0.68)
        word = "SUPERCALIFRAGILISTICEXPIALIDOCIOUS"
        cases = [r"GALLARDO\NREFORGED", r"FORGED IN\NCARBON", "THE BASE", "SCAN & DESIGN",
                 "ပုဂံ ၅:၃၀", "နှစ် ၁,၀၀၀", word, "W" * 200]
        for expected in cases:
            title = expected.replace(r"\N", " ")
            with self.subTest(title=title), tempfile.TemporaryDirectory() as d:
                path = Path(d) / "title.ass"
                write_captions({"width": 1080, "height": 1920, "scenes": [
                    {"start": 0, "end": 6, "onScreenText": title}]}, path)
                events = [line.split(",", 4) for line in path.read_text().splitlines()
                          if line.startswith("Dialogue:")]
                pages = []
                for bg, text in zip(events[::2], events[1::2], strict=True):
                    self.assertEqual(bg[1:3], text[1:3])
                    _, page = text[4].split("}", 1)
                    override = re.match(r"\{\\fs(\d+)\}", page)
                    size = int(override[1]) if override else 91
                    if override:
                        page = page[override.end():]
                    pages.append(page)
                    if title == word:
                        self.assertLess(size, 91)
                    elif " " in title:
                        self.assertIsNone(override)
                    lines = page.split(r"\N")
                    widths = [units(line) * size * TITLE_EM_FACTOR for line in lines]
                    width = min(914, max(int(size * 3.5), math.ceil(max(widths)) + 100))
                    height = len(lines) * int(size * 1.05) + 42
                    for line_width in widths:
                        self.assertLessEqual(line_width + 100, width)
                    drawing = rounded_rect_ass(width, height, 22)
                    self.assertEqual(bg[4], rf"{{\an7\pos({(1080-width)//2},274)\p1}}{drawing}{{\p0}}")
                    self.assertTrue(text[4].startswith(rf"{{\an5\pos(540,{274+height//2})}}"))
                if title == "W" * 200:
                    self.assertEqual("".join(pages).replace(r"\N", ""), title)
                else:
                    self.assertEqual(pages, [expected])

    @unittest.skipUnless(shutil.which("ffmpeg"), "requires the editor worker's ffmpeg")
    def test_uppercase_title_pixels_inside_pill(self):
        titles = ["GALLARDO REFORGED", "FORGED IN CARBON"]
        w, h = 1080, 1920
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "titles.ass"
            write_captions({"width": w, "height": h, "scenes": [
                {"start": i, "end": i + 1, "onScreenText": title}
                for i, title in enumerate(titles)]}, path)
            ass = path.read_text().splitlines()
            fonts = ensure_font()

            def render_layer(layer):
                path.write_text("\n".join(line for line in ass if not line.startswith("Dialogue:")
                                          or line.startswith(f"Dialogue: {layer},")) + "\n")
                result = subprocess.run([
                    "ffmpeg", "-hide_banner", "-f", "lavfi", "-i", f"color=gray:s={w}x{h}:r=1,format=rgb24",
                    "-vf", caption_filter(path, fonts) + ",extractplanes=r", "-frames:v", str(len(titles)),
                    "-f", "rawvideo", "-",
                ], check=True, capture_output=True)
                self.assertNotIn(b"failed to find any fallback", result.stderr.lower())
                if layer == 2:
                    self.assertRegex(result.stderr, rb"fontselect: .*NotoSansMyanmar-Bold")
                self.assertEqual(len(result.stdout), w * h * len(titles))
                return result.stdout

            pill, glyphs = render_layer(1), render_layer(2)

        # Every change from gray counts, including the outline and faint antialiasing.
        # Only dark fill counts as interior, not the light stroke or source gray.
        gray = glyphs[:1]
        for i, title in enumerate(titles):
            occupied = []
            for y in range(h):
                start = (i * h + y) * w
                row = glyphs[start:start+w]
                ink = row.strip(gray)
                if not ink:
                    continue
                occupied.append(y)
                left = w - len(row.lstrip(gray))
                right = left + len(ink)
                self.assertTrue(0 < left and right < w and 0 < y < h-1, (title, y))
                # Require a one-pixel erosion in both axes, even at rounded corners.
                for offset in (-w, 0, w):
                    base = start + offset
                    self.assertLess(max(pill[base+left-1:base+right+1]), gray[0], (title, y))
            self.assertTrue(occupied, title)
            self.assertEqual(sum(b > a + 1 for a, b in zip(occupied, occupied[1:])), 1, title)

    def test_title_contrast(self):
        self.assertEqual(ink_for("#ffea00"), "000000")
        self.assertEqual(ink_for("#7c3aed"), "FFFFFF")

    def test_myanmar_pages(self):
        text = "မြန်မာနိုင်ငံရဲ့မြေပုံကိုကြည့်ပါ။" * 5
        pages = list(caption_pages(text, 15, 1.5, 12))
        self.assertGreater(len(pages), 1)
        self.assertEqual(pages[0][0], 1.5)
        self.assertAlmostEqual(pages[-1][1], 12)
        lines = []
        for i, (a, b, page) in enumerate(pages):
            if i:
                self.assertAlmostEqual(a, pages[i-1][1])
            self.assertLess(a, b)
            self.assertLessEqual(page.count(r"\N"), 1)
            lines.extend(page.split(r"\N"))
        self.assertEqual("".join(lines), text)
        for line in lines:
            self.assertFalse(unicodedata.category(line[0]).startswith("M"))
            self.assertFalse(line.endswith("္"))

    def test_no_duplicate_titles_or_ass_overrides(self):
        self.assertNotIn("\\", ass_text(r"{\p1}\N"))
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "test.ass"
            write_captions({
                "width": 1080, "height": 1920, "brandColor": "invalid",
                "scenes": [{"start": 0, "end": 2, "narration": "ပုဂံ။", "onScreenText": "ပုဂံ"}],
            }, path)
            data = path.read_text()
            self.assertNotIn("Dialogue: 1,", data)
            self.assertIn("Dialogue: 0,0:00:00.00,0:00:02.00,Default,ပုဂံ။", data)
