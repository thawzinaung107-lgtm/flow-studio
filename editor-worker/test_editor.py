import shutil
import subprocess
import tempfile
import unittest
import unicodedata
from pathlib import Path

from render import ass_text, caption_filter, caption_pages, ink_for, write_captions
from transcribe import piece_boundaries


class EditorTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which("ffmpeg"), "requires the editor worker's ffmpeg")
    def test_burmese_shaping_in_rendered_pixels(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "test.ass"
            write_captions({
                "width": 540, "height": 960,
                "scenes": [{"start": 0, "end": 2, "narration": "မြန်မာနိုင်ငံကို ကြည့်ပါ။",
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
