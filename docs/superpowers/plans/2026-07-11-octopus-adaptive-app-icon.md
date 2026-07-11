# Octopus Sharp Native-Size App Icon Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the blurry scaled outline icon with a filled blue-and-white octopus whose ten Windows ICO frames are drawn directly at their target sizes and remain sharp in the real Windows taskbar.

**Architecture:** `src-tauri/icons/icon.svg` is the editable visual reference. `scripts/generate_icon.py` is the reproducible native-frame generator: it draws every target size independently with integer-aligned Pillow primitives, serializes each frame as its own PNG payload, and assembles the ICO container without resizing. Standard-library unit tests prove exact colors, target dimensions, native-frame identity, and the solid-pixel threshold.

**Tech Stack:** Python 3.13, Pillow 12, Python `unittest`, SVG 1.1, Windows ICO/PNG payloads, Tauri 2, Vite 5.

## Global Constraints

- Use one opaque blue icon for both light and dark system surfaces; do not add runtime theme detection.
- Use design colors `#316AA6` and `#FFFFFF` only; no orange, gradients, shadows, text, outline-only octopus, or release-node decoration.
- The octopus must be a white filled silhouette with two blue negative-space eyes.
- Draw 16, 20, 24, 32, 40, 48, 64, 96, 128, and 256 px frames directly at each target size; never resize another frame or a master raster.
- Align background, silhouette, eyes, and tentacles to integer target pixels.
- At least 80% of every frame's visible pixels must be fully opaque exact brand blue or exact white.
- Preserve the existing Tauri bundle reference `icons/icon.ico`.
- Do not keep old icons, temporary PNGs, preview images, backups, or aliases in tracked paths.
- Do not modify or revert concurrent Sidebar work.
- Git commit messages must be Chinese.

## File Structure

- Create `scripts/generate_icon.py`: deterministic native-size frame renderer and ICO writer.
- Create `scripts/test_generate_icon.py`: focused generator and generated-asset contract tests.
- Modify `src-tauri/icons/icon.svg`: filled-octopus vector reference.
- Modify `src-tauri/icons/icon.ico`: generated ten-frame Windows icon.
- Verify unchanged `src-tauri/tauri.conf.json`: continues to reference `icons/icon.ico`.

---

### Task 1: Build the Native-Size Icon Generator

**Files:**
- Create: `scripts/generate_icon.py`
- Create: `scripts/test_generate_icon.py`
- Modify: `src-tauri/icons/icon.svg`

**Interfaces:**
- Produces: `SIZES: tuple[int, ...]`, `render_frame(size: int) -> PIL.Image.Image`, `solid_pixel_ratio(image: Image.Image) -> float`, `write_ico(path: Path, frames: dict[int, Image.Image]) -> None`, and `generate(path: Path) -> None`.
- Produces: a filled-octopus SVG reference using `#316AA6` and `#FFFFFF`.

- [ ] **Step 1: Write the failing generator tests**

Create `scripts/test_generate_icon.py`:

```python
from pathlib import Path
from tempfile import TemporaryDirectory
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

    def test_generated_ico_embeds_each_direct_frame_without_resizing(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / 'icon.ico'
            generate(path)
            icon = Image.open(path)
            self.assertEqual(icon.ico.sizes(), {(size, size) for size in SIZES})
            for size in SIZES:
                with self.subTest(size=size):
                    embedded = icon.ico.getimage((size, size)).convert('RGBA')
                    self.assertEqual(list(embedded.getdata()), list(render_frame(size).getdata()))


if __name__ == '__main__':
    unittest.main()
```

- [ ] **Step 2: Run the focused tests to verify failure**

Run:

```text
python -m unittest scripts/test_generate_icon.py -v
```

Expected: FAIL because `scripts.generate_icon` does not exist.

- [ ] **Step 3: Implement the native-size renderer and ICO writer**

Create `scripts/generate_icon.py`:

```python
from argparse import ArgumentParser
from io import BytesIO
from pathlib import Path
import struct

from PIL import Image, ImageDraw

SIZES = (16, 20, 24, 32, 40, 48, 64, 96, 128, 256)
BLUE = (49, 106, 166, 255)
WHITE = (255, 255, 255, 255)
TRANSPARENT = (0, 0, 0, 0)


def px(size: int, ratio: float) -> int:
    return int(round(size * ratio))


def render_frame(size: int) -> Image.Image:
    if size not in SIZES:
        raise ValueError(f'unsupported icon size: {size}')

    image = Image.new('RGBA', (size, size), TRANSPARENT)
    draw = ImageDraw.Draw(image)
    margin = max(1, px(size, 0.045))
    edge = size - 1 - margin
    draw.rounded_rectangle(
        (margin, margin, edge, edge),
        radius=max(2, px(size, 0.22)),
        fill=BLUE,
    )

    draw.rounded_rectangle(
        (px(size, 0.29), px(size, 0.16), px(size, 0.71), px(size, 0.70)),
        radius=max(2, px(size, 0.19)),
        fill=WHITE,
    )
    draw.rounded_rectangle(
        (px(size, 0.11), px(size, 0.43), px(size, 0.89), px(size, 0.82)),
        radius=max(2, px(size, 0.19)),
        fill=WHITE,
    )

    tentacle_width = max(2, px(size, 0.11))
    tentacle_top = px(size, 0.72)
    tentacle_bottom = min(edge - 1, px(size, 0.91))
    for center_ratio in (0.31, 0.50, 0.69):
        center = px(size, center_ratio)
        left = center - tentacle_width // 2
        right = left + tentacle_width - 1
        draw.rounded_rectangle(
            (left, tentacle_top, right, tentacle_bottom),
            radius=max(1, tentacle_width // 2),
            fill=WHITE,
        )

    eye_radius = max(1, px(size, 0.045))
    eye_y = px(size, 0.57)
    for eye_x in (px(size, 0.38), px(size, 0.62)):
        draw.ellipse(
            (eye_x - eye_radius, eye_y - eye_radius, eye_x + eye_radius, eye_y + eye_radius),
            fill=BLUE,
        )
    return image


def solid_pixel_ratio(image: Image.Image) -> float:
    visible = [pixel for pixel in image.getdata() if pixel[3] != 0]
    if not visible:
        return 0.0
    solid = sum(pixel in (BLUE, WHITE) for pixel in visible)
    return solid / len(visible)


def png_payload(image: Image.Image) -> bytes:
    output = BytesIO()
    image.save(output, format='PNG', optimize=False)
    return output.getvalue()


def write_ico(path: Path, frames: dict[int, Image.Image]) -> None:
    sizes = tuple(sorted(frames))
    if sizes != SIZES:
        raise ValueError(f'expected sizes {SIZES}, got {sizes}')
    payloads = [png_payload(frames[size]) for size in sizes]
    offset = 6 + 16 * len(sizes)
    entries = []
    for size, payload in zip(sizes, payloads):
        dimension = 0 if size == 256 else size
        entries.append(struct.pack(
            '<BBBBHHII',
            dimension, dimension, 0, 0, 1, 32, len(payload), offset,
        ))
        offset += len(payload)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(
        struct.pack('<HHH', 0, 1, len(sizes)) + b''.join(entries) + b''.join(payloads)
    )


def generate(path: Path) -> None:
    write_ico(path, {size: render_frame(size) for size in SIZES})


def main() -> None:
    parser = ArgumentParser(description='Generate the native-size Octopus Windows icon.')
    parser.add_argument(
        '--output',
        type=Path,
        default=Path('src-tauri/icons/icon.ico'),
    )
    args = parser.parse_args()
    generate(args.output)


if __name__ == '__main__':
    main()
```

- [ ] **Step 4: Replace the SVG reference with the filled design**

Write `src-tauri/icons/icon.svg`:

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" role="img" aria-labelledby="title description">
  <title id="title">Octopus</title>
  <desc id="description">White filled octopus on a blue rounded square</desc>
  <rect x="6" y="6" width="116" height="116" rx="28" fill="#316AA6"/>
  <path fill="#FFFFFF" d="M37 57V44a27 27 0 0 1 54 0v13c15 4 23 15 23 31v10c0 8-6 14-14 14H28c-8 0-14-6-14-14V88c0-16 8-27 23-31Zm-2 39h14v20a7 7 0 0 1-14 0V96Zm22 0h14v20a7 7 0 0 1-14 0V96Zm22 0h14v20a7 7 0 0 1-14 0V96Z"/>
  <circle cx="49" cy="73" r="6" fill="#316AA6"/>
  <circle cx="79" cy="73" r="6" fill="#316AA6"/>
</svg>
```

- [ ] **Step 5: Run focused tests and SVG validation**

Run:

```text
python -m unittest scripts/test_generate_icon.py -v
```

Expected: 3 tests PASS.

Validate the SVG using Python's standard XML parser and exact color/prohibition checks.

Expected: XML parses; `viewBox` is `0 0 128 128`; `#316AA6` and `#FFFFFF` are present; `stroke`, `gradient`, `shadow`, and `orange` are absent.

- [ ] **Step 6: Commit the generator and reference**

```text
git add scripts/generate_icon.py scripts/test_generate_icon.py src-tauri/icons/icon.svg
git commit -m "功能：添加原生尺寸图标生成器"
```

---

### Task 2: Generate and Inspect the Sharp ICO

**Files:**
- Modify: `src-tauri/icons/icon.ico`
- Verify unchanged: `src-tauri/tauri.conf.json`

**Interfaces:**
- Consumes: `generate(Path)` and `render_frame(size)` from Task 1.
- Produces: exact native frames `[16, 20, 24, 32, 40, 48, 64, 96, 128, 256]` at `src-tauri/icons/icon.ico`.

- [ ] **Step 1: Generate the tracked ICO**

Run:

```text
python scripts/generate_icon.py
```

Expected: `src-tauri/icons/icon.ico` is replaced by a non-empty ICO assembled from ten independently rendered PNG payloads.

- [ ] **Step 2: Run the focused generator and embedded-frame tests**

Run:

```text
python -m unittest scripts/test_generate_icon.py -v
```

Expected: 3 tests PASS, including pixel-for-pixel equality between every embedded ICO frame and a fresh direct render at that size.

- [ ] **Step 3: Inspect all sizes at 1:1 on both themes**

Create one temporary, untracked comparison image containing all ten frames without resizing. Place one row on `#F7F8FA` and one row on `#20242B`; label outside the icon cells so labels do not alter icon pixels.

Expected for every size: crisp blue square boundary, solid white body, two separated blue eyes, and three recognizable lower tentacles. No gray halo, soft focus, or undersized subject.

- [ ] **Step 4: Verify Tauri integration and production build**

Verify `src-tauri/tauri.conf.json` still contains exactly `"icon": ["icons/icon.ico"]`, then run:

```text
npm run build
```

Expected: icon path validation succeeds and TypeScript/Vite exit 0. The existing Vite large-chunk advisory is non-blocking because this change contains no JavaScript bundle changes.

- [ ] **Step 5: Commit the generated ICO**

```text
git add src-tauri/icons/icon.ico
git commit -m "设计：提升应用图标全尺寸清晰度"
```

---

### Task 3: Verify the Real Windows Taskbar Result

**Files:**
- Verify only: built Tauri application and Windows taskbar.
- Do not commit: screenshots, temporary previews, build outputs, or icon-cache artifacts.

**Interfaces:**
- Consumes: the committed native-size ICO from Task 2.
- Produces: visual evidence that the actual Windows shell selects and displays a sharp native frame.

- [ ] **Step 1: Launch a freshly rebuilt Tauri development app**

Stop any prior Octopus process, then run:

```text
npm run tauri dev
```

Expected: a newly rebuilt Octopus window opens and its taskbar button uses the filled-octopus icon.

- [ ] **Step 2: Eliminate stale Windows icon-cache evidence**

If the taskbar still shows the outlined icon, stop the app, rebuild it, unpin any stale pinned Octopus shortcut, and relaunch the new executable. Do not delete user-wide icon-cache databases.

Expected: the taskbar shows the filled white silhouette rather than the prior outlined asset.

- [ ] **Step 3: Capture and inspect the real taskbar at 1:1**

Capture the Windows desktop using Pillow `ImageGrab.grab()` while Octopus and at least one neighboring system application icon are visible. Inspect the taskbar crop at original resolution, not an enlarged interpolation.

Expected: Octopus has a crisp boundary and solid body, no gray halo or soft-focus outline, and its perceived size and edge clarity are not visibly weaker than the neighboring icon.

- [ ] **Step 4: Record the verification result**

If the real taskbar result meets the expected criteria, record the exact launch command, selected ICO frame if identifiable, display scaling, and visual finding in the SDD report. If it fails, do not claim completion: return to Task 1 geometry, change only integer-aligned renderer parameters, regenerate the ICO, rerun focused tests, and repeat this real-shell check.

Expected: verified real-shell evidence with no additional tracked files.
