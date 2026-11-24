"""tools/make-icons.py

Generates every raster brand asset from the single vector mark in tools/mark.py.
Everything is written under public/favicon/, the folder the site serves:

  public/favicon/favicon.svg            vector, ink-centred on the rounded Noir tile
  public/favicon/favicon.ico            16 / 32 / 48 embedded
  public/favicon/apple-touch-icon.png   180x180, solid ground, ~10% padding
  public/favicon/icon-192.png           manifest icon, ~6% padding
  public/favicon/icon-512.png           manifest icon, ~6% padding

The link-preview image (public/og-image.jpg) is not made here: run
`npm run brand` for it.

Run with `npm run icons`. Needs Pillow.
"""

import os
import sys
from PIL import Image, ImageDraw

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from mark import mark_polygon, mark_bbox, VIEW, CORNER_R, BG, FG  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "public", "favicon")

# Noir palette, straight from THEMES.noir in player.jsx.
C_BG = (10, 9, 7)
C_ACCENT = (232, 200, 144)

SS = 4  # supersampling factor


# --- the mark --------------------------------------------------------

def mark_fitted(box_w, box_h, cx, cy):
    """Mark polygon scaled to fit box_w x box_h and centred on its own ink at (cx, cy)."""
    x0, y0, x1, y1 = mark_bbox()
    iw, ih = x1 - x0, y1 - y0
    s = min(box_w / iw, box_h / ih)
    return [(cx + (x - (x0 + iw / 2)) * s, cy + (y - (y0 + ih / 2)) * s)
            for x, y in mark_polygon()]


def tile(size, pad_frac, radius_frac=None, bg=C_BG, fg=C_ACCENT):
    """A square icon: rounded (or square) ground with the ink-centred mark on top."""
    n = size * SS
    img = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if radius_frac is None:
        d.rectangle([0, 0, n - 1, n - 1], fill=bg + (255,))
    else:
        d.rounded_rectangle([0, 0, n - 1, n - 1], radius=n * radius_frac, fill=bg + (255,))
    inner = n * (1 - 2 * pad_frac)
    d.polygon(mark_fitted(inner, inner, n / 2, n / 2), fill=fg + (255,))
    return img.resize((size, size), Image.LANCZOS)


def write_favicon_svg(path):
    """Vector twin of the PNG icons: same rounded tile, same ink-centred mark."""
    from mark import MARK_PATH
    x0, y0, x1, y1 = mark_bbox()
    dx = VIEW / 2 - (x0 + x1) / 2
    dy = VIEW / 2 - (y0 + y1) / 2
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {VIEW:.0f} {VIEW:.0f}" '
        f'role="img" aria-label="AudiOptix">\n'
        f'  <rect width="{VIEW:.0f}" height="{VIEW:.0f}" rx="{CORNER_R:.0f}" fill="{BG}"/>\n'
        f'  <path transform="translate({dx:.2f} {dy:.2f})" d="{MARK_PATH}" fill="{FG}"/>\n'
        f'</svg>\n'
    )
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(svg)


# --- main ------------------------------------------------------------

def main():
    os.makedirs(OUT, exist_ok=True)

    write_favicon_svg(os.path.join(OUT, "favicon.svg"))
    print("public/favicon/favicon.svg")

    ico_sizes = [16, 32, 48]
    frames = [tile(s, 0.13, radius_frac=CORNER_R / VIEW) for s in ico_sizes]
    frames[0].save(os.path.join(OUT, "favicon.ico"), format="ICO",
                   sizes=[(s, s) for s in ico_sizes], append_images=frames[1:])
    print("public/favicon/favicon.ico  (16/32/48)")

    # iOS masks its own corners and renders transparency as black: solid ground, 10% padding.
    tile(180, 0.10, radius_frac=None).convert("RGB").save(
        os.path.join(OUT, "apple-touch-icon.png"))
    print("public/favicon/apple-touch-icon.png  180x180, solid ground, 10% padding")

    for s in (192, 512):
        tile(s, 0.06, radius_frac=CORNER_R / VIEW).save(
            os.path.join(OUT, f"icon-{s}.png"))
        print(f"public/favicon/icon-{s}.png  ~6% padding")


if __name__ == "__main__":
    main()
