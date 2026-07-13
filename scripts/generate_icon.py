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
    body_bottom = px(size, 0.75 if size <= 24 else 0.82)
    draw.rounded_rectangle(
        (px(size, 0.11), px(size, 0.43), px(size, 0.89), body_bottom),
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
    available_sizes = tuple(sorted(frames))
    if available_sizes != SIZES:
        raise ValueError(f'expected sizes {SIZES}, got {available_sizes}')
    sizes = (available_sizes[-1], *available_sizes[:-1])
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
