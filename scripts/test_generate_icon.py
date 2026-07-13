from pathlib import Path
from tempfile import TemporaryDirectory
import struct
import unittest

from PIL import Image

from scripts.generate_icon import BLUE, SIZES, WHITE, generate, render_frame, solid_pixel_ratio


class IconGeneratorTests(unittest.TestCase):
    def test_each_frame_is_native_sized_crisp_and_uses_only_brand_colors(self):
        allowed = {(0, 0, 0, 0), BLUE, WHITE}
        for size in SIZES:
            with self.subTest(size=size):
                frame = render_frame(size)
                self.assertEqual(frame.size, (size, size))
                self.assertEqual(frame.mode, 'RGBA')
                self.assertTrue(set(frame.getdata()).issubset(allowed))
                self.assertGreaterEqual(solid_pixel_ratio(frame), 0.80)

    def test_smallest_frame_keeps_background_body_eyes_and_three_tentacles(self):
        frame = render_frame(16)
        self.assertEqual(frame.getpixel((8, 2)), BLUE)
        self.assertEqual(frame.getpixel((8, 7)), WHITE)
        self.assertEqual(frame.getpixel((6, 9)), BLUE)
        self.assertEqual(frame.getpixel((10, 9)), BLUE)
        for x in (5, 8, 11):
            self.assertEqual(frame.getpixel((x, 13)), WHITE)
        for x in (6, 9):
            self.assertEqual(frame.getpixel((x, 13)), BLUE)

    def test_generated_ico_embeds_each_direct_frame_without_resizing(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / 'icon.ico'
            generate(path)
            with Image.open(path) as icon:
                self.assertEqual(icon.ico.sizes(), {(size, size) for size in SIZES})
                for size in SIZES:
                    with self.subTest(size=size):
                        embedded = icon.ico.getimage((size, size)).convert('RGBA')
                        self.assertEqual(list(embedded.getdata()), list(render_frame(size).getdata()))

    def test_generated_ico_places_256_frame_first_for_tauri_window_icon(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / 'icon.ico'
            generate(path)

            payload = path.read_bytes()
            _, _, count = struct.unpack_from('<HHH', payload)
            width, height = struct.unpack_from('<BB', payload, 6)

            self.assertEqual(count, len(SIZES))
            self.assertEqual((width, height), (0, 0))


if __name__ == '__main__':
    unittest.main()
