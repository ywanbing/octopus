# Octopus Adaptive App Icon Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the orange Windows application icon with the approved `#316AA6` blue background and white outlined octopus icon, preserving a maintainable SVG source and a multi-size ICO.

**Architecture:** `src-tauri/icons/icon.svg` is the canonical vector asset. Render it at high resolution through Chromium, then use Pillow to encode the approved Windows size set into the existing `src-tauri/icons/icon.ico` path so the Tauri configuration remains unchanged.

**Tech Stack:** SVG 1.1, Chromium, Python 3.13, Pillow 12, Tauri 2, Vite 5.

## Global Constraints

- Use one opaque icon for both light and dark system surfaces; do not add runtime theme detection.
- Use background `#316AA6` and foreground `#FFFFFF` only; no orange, gradients, shadows, text, or release-node decoration.
- Keep a `128 × 128` SVG view box with an approximately 8-unit safe area and 27-unit corner radius.
- Use rounded line caps and joins with an approximately 8-unit primary stroke.
- Preserve the existing Tauri bundle reference `icons/icon.ico`.
- The ICO must contain 16, 20, 24, 32, 40, 48, 64, 96, 128, and 256 px entries.
- Do not keep a backup, alias, or deprecated copy of the orange icon.
- Git commit messages must be Chinese.

## File Structure

- Create `src-tauri/icons/icon.svg`: canonical, human-editable vector icon.
- Modify `src-tauri/icons/icon.ico`: generated Windows application icon containing all approved sizes.
- Do not modify `src-tauri/tauri.conf.json`: its existing relative path already resolves to the generated ICO.

---

### Task 1: Create the Canonical Octopus Vector

**Files:**
- Create: `src-tauri/icons/icon.svg`

**Interfaces:**
- Consumes: the approved A1 geometry and the project accent color `#316AA6`.
- Produces: a self-contained SVG with `viewBox="0 0 128 128"` for raster export.

- [ ] **Step 1: Create the SVG source**

Write `src-tauri/icons/icon.svg` exactly as follows:

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" role="img" aria-labelledby="title description">
  <title id="title">Octopus</title>
  <desc id="description">White outlined octopus on a blue rounded square</desc>
  <rect x="8" y="8" width="112" height="112" rx="27" fill="#316AA6"/>
  <g fill="none" stroke="#FFFFFF" stroke-width="8" stroke-linecap="round" stroke-linejoin="round">
    <path d="M39 54V46a25 25 0 0 1 50 0v8"/>
    <path d="M39 52C24 54 14 65 14 79c0 15 12 27 27 27h46c15 0 27-12 27-27 0-14-10-25-25-27"/>
    <path d="M39 106v7M61 106v7M83 106v7"/>
  </g>
  <circle cx="49" cy="73" r="4" fill="#FFFFFF"/>
  <circle cx="79" cy="73" r="4" fill="#FFFFFF"/>
</svg>
```

- [ ] **Step 2: Validate the SVG structure**

Run with Python's standard XML parser:

```text
python -c "import xml.etree.ElementTree as ET; root=ET.parse('src-tauri/icons/icon.svg').getroot(); assert root.attrib['viewBox']=='0 0 128 128'; text=open('src-tauri/icons/icon.svg', encoding='utf-8').read(); assert '#316AA6' in text and '#FFFFFF' in text; assert not any(word in text.lower() for word in ('gradient', 'shadow', 'orange')); print('SVG OK')"
```

Expected: `SVG OK` and exit code 0.

- [ ] **Step 3: Preview against both system surfaces**

Render the SVG at 256 px on a split preview whose left half is `#F7F8FA` and right half is `#20242B`. Confirm the blue rounded square has a visible boundary on both halves and that the white head, eyes, body, and three tentacles remain distinct.

Expected: no clipping, no transparent subject, and no orange pixels.

---

### Task 2: Generate and Verify the Windows ICO

**Files:**
- Modify: `src-tauri/icons/icon.ico`
- Verify unchanged: `src-tauri/tauri.conf.json:27`

**Interfaces:**
- Consumes: `src-tauri/icons/icon.svg` from Task 1 and a 1024 × 1024 Chromium rasterization of that SVG.
- Produces: `src-tauri/icons/icon.ico` with sizes `[16, 20, 24, 32, 40, 48, 64, 96, 128, 256]`.

- [ ] **Step 1: Render a lossless source raster**

Open `src-tauri/icons/icon.svg` in Chromium at a 1024 × 1024 viewport with zero page margin. Capture the SVG element itself to a temporary PNG outside tracked source paths.

Expected: the PNG is exactly 1024 × 1024 RGBA and visually matches Task 1.

- [ ] **Step 2: Encode the approved ICO size set**

Use Pillow 12 to load the 1024 px PNG, resize from that master with `Image.Resampling.LANCZOS`, and save the frames to `src-tauri/icons/icon.ico` in ascending order for these exact sizes:

```python
from pathlib import Path
from PIL import Image

sizes = [(size, size) for size in (16, 20, 24, 32, 40, 48, 64, 96, 128, 256)]
source = Image.open(Path(temp_png_path)).convert('RGBA')
source.save(
    'src-tauri/icons/icon.ico',
    format='ICO',
    sizes=sizes,
)
```

Expected: `src-tauri/icons/icon.ico` replaces the prior orange icon and is non-empty.

- [ ] **Step 3: Verify every ICO frame**

Run a Pillow inspection that iterates `image.ico.sizes()` and checks the exact expected set:

```text
python -c "from PIL import Image; expected={(n,n) for n in (16,20,24,32,40,48,64,96,128,256)}; image=Image.open('src-tauri/icons/icon.ico'); actual=image.ico.sizes(); assert actual==expected, (actual, expected); print('ICO sizes OK:', sorted(actual))"
```

Expected: `ICO sizes OK:` followed by all ten sizes and exit code 0.

- [ ] **Step 4: Verify light/dark legibility at small sizes**

Create a temporary comparison image showing the 16, 24, 32, 48, 128, and 256 px frames on both `#F7F8FA` and `#20242B`. Inspect it at 1:1 scale.

Expected: each size retains a blue outer shape, a white octopus head/body, two eyes, and three bottom tentacles; neither background swallows the icon boundary.

- [ ] **Step 5: Verify the Tauri icon contract**

Run:

```text
python -c "import json, pathlib; config=json.loads(pathlib.Path('src-tauri/tauri.conf.json').read_text(encoding='utf-8')); icons=config['bundle']['icon']; assert icons==['icons/icon.ico'], icons; assert pathlib.Path('src-tauri/icons/icon.ico').is_file(); print('Tauri icon path OK')"
```

Expected: `Tauri icon path OK` and exit code 0.

- [ ] **Step 6: Smoke-test the production build**

Run:

```text
npm run build
```

Expected: TypeScript and Vite complete with exit code 0.

- [ ] **Step 7: Commit the icon replacement**

```text
git add src-tauri/icons/icon.svg src-tauri/icons/icon.ico
git commit -m "设计：替换自适应章鱼应用图标"
```

Expected: one commit containing the SVG source and generated ICO only.
