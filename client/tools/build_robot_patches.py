"""Build small feathered expression sprites for the robot avatar.

The source portraits are generated edits of tools/robot/reference.png. All animation
frames use the same 896×1200 composition; the browser blends only localized
patches so that the helmet, mechanical stand and background never flicker.

Dependencies: pip install Pillow numpy
Run from the project root: python tools/build_robot_patches.py
"""
from pathlib import Path
import json

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "tools" / "robot"
OUTPUT = ROOT / "src" / "assets" / "robot"
OUTPUT.mkdir(parents=True, exist_ok=True)

# (frame, box in full-image pixels, solid central portion of feathered ellipse)
SPECS = {
    "blink": ("blink", (281, 326, 644, 455), .62),
    "smileEyes": ("smile", (273, 287, 652, 483), .56),
    "smileMouth": ("smile", (273, 452, 653, 712), .53),
    "concernEyes": ("concern", (266, 255, 657, 487), .52),
    "concernMouth": ("concern", (328, 497, 606, 685), .54),
    "surpriseEyes": ("surprise", (278, 278, 652, 475), .53),
    "mouthOh": ("open", (345, 507, 579, 678), .53),
    "mouthAh": ("aa", (345, 506, 579, 684), .53),
}


def feather_mask(width: int, height: int, solid: float) -> Image.Image:
    y, x = np.ogrid[:height, :width]
    rx = width * .485
    ry = height * .485
    radius = np.sqrt(((x - width / 2) / rx) ** 2 + ((y - height / 2) / ry) ** 2)
    t = np.clip((1 - radius) / (1 - solid), 0, 1)
    alpha = (t * t * (3 - 2 * t) * 255).astype(np.uint8)
    return Image.fromarray(alpha, mode="L")


def main() -> None:
    base = Image.open(SOURCE / "base.png").convert("RGB")
    base.save(OUTPUT / "base.webp", "WEBP", quality=88, method=6)
    metadata = {}
    for key, (source, box, solid) in SPECS.items():
        frame = Image.open(SOURCE / f"{source}.png").convert("RGBA")
        if frame.size != base.size:
            raise ValueError(f"Frame {source} does not align with the base portrait")
        x0, y0, x1, y1 = box
        sprite = frame.crop(box)
        sprite.putalpha(feather_mask(x1 - x0, y1 - y0, solid))
        sprite.save(OUTPUT / f"{key}.webp", "WEBP", quality=91, method=6)
        metadata[key] = {"x": x0, "y": y0, "w": x1 - x0, "h": y1 - y0}
    (OUTPUT / "patches.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n")
    print(f"Built robot portrait and {len(metadata)} sprites in {OUTPUT}")


if __name__ == "__main__":
    main()
