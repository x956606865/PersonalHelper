# Builds build/icon.png (1024 px app icon), build/icon.icns and src/renderer/logo.png from build/icon-source.png.
# Run from the repository root: python3 scripts/make-icon.py   (needs Pillow and numpy; macOS iconutil for the .icns)

import os
import subprocess
import tempfile
import numpy as np
from PIL import Image, ImageFilter

src, out_dir = 'build/icon-source.png', 'build'
SS = 4                      # supersampling for clean edges
CANVAS, TILE = 1024, 824    # macOS icon grid: an 824 px tile centred on a 1024 px canvas

# 1. The art: flatten on white, keep only the drawing (the generated tile and its ragged shadow are dropped).
rgba = Image.open(src).convert('RGBA')
flat = Image.new('RGB', rgba.size, 'white'); flat.paste(rgba, mask=rgba.split()[3])
a = np.asarray(flat).astype(np.int16)
h, w, _ = a.shape
inner = np.zeros((h, w), bool); m = int(w * 0.14); inner[m:h - m, m:w - m] = True
drawn = ((a.max(2) - a.min(2) > 14) | (a.sum(2) / 3 < 205)) & inner
ys, xs = np.where(drawn)
box = (xs.min() - 6, ys.min() - 6, xs.max() + 7, ys.max() + 7)
art = np.asarray(flat.crop(box)).astype(np.float64)
# Colour-to-alpha against white: composited back on white it is pixel-identical, and it sits on any tile without a seam.
alpha = (255 - art.min(2)) / 255
safe = np.where(alpha > 0, alpha, 1)[..., None]
colour = np.clip((art - (1 - alpha[..., None]) * 255) / safe, 0, 255)
# Faint grey left over from the generated tile sits outside the drawing. The outlines enclose the drawing, so flood the
# outside from the corners with the outlines (slightly thickened to seal hairline gaps) as walls, and clear what is faint there.
from PIL import ImageDraw
walls = Image.fromarray(((alpha > 0.30) * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(5))
padded = Image.new('L', (walls.width + 2, walls.height + 2), 0); padded.paste(walls, (1, 1))
ImageDraw.floodfill(padded, (0, 0), 128)
outside = np.asarray(padded)[1:-1, 1:-1] == 128
alpha = np.where(outside & (alpha < 0.30), 0, alpha)
art_rgba = Image.fromarray(np.dstack([colour, alpha * 255]).astype(np.uint8))

# 2. The tile: a superellipse, drawn large and scaled down.
n = CANVAS * SS
yy, xx = np.mgrid[0:n, 0:n]
c, r = (n - 1) / 2, TILE * SS / 2
inside = (np.abs((xx - c) / r) ** 5 + np.abs((yy - c) / r) ** 5) <= 1
mask = Image.fromarray((inside * 255).astype(np.uint8)).resize((CANVAS, CANVAS), Image.LANCZOS)

icon = Image.new('RGBA', (CANVAS, CANVAS), (0, 0, 0, 0))
shadow = Image.new('L', (CANVAS, CANVAS), 0); shadow.paste(mask.point(lambda v: int(v * 0.30)), (0, 12))
icon.paste((40, 20, 30, 255), mask=shadow.filter(ImageFilter.GaussianBlur(14)))
# A barely-there top-to-bottom tint keeps the white tile from looking flat on a white Dock.
grad = np.linspace(255, 246, CANVAS)[:, None] * np.ones((1, CANVAS))
tile = Image.fromarray(np.dstack([grad, grad - 2 * (255 - grad) / 9, grad, np.full_like(grad, 255)]).astype(np.uint8))
icon.paste(tile, mask=mask)

# 3. Art on the tile: as large as fits with a margin, a touch below centre so the head has air above it.
limit = int(TILE * 0.80)
scale = min(limit / art_rgba.width, limit / art_rgba.height)
art_small = art_rgba.resize((round(art_rgba.width * scale), round(art_rgba.height * scale)), Image.LANCZOS)
layer = Image.new('RGBA', (CANVAS, CANVAS), (0, 0, 0, 0))
layer.paste(art_small, ((CANVAS - art_small.width) // 2, (CANVAS - art_small.height) // 2 + 14))
layer.putalpha(Image.composite(layer.split()[3], Image.new('L', (CANVAS, CANVAS), 0), mask))
icon = Image.alpha_composite(icon, layer)
icon.save(f'{out_dir}/icon.png')

# 4. The sizes macOS asks for, and the small copy the app shows in its own sidebar.
with tempfile.TemporaryDirectory() as work:
    iconset = os.path.join(work, 'icon.iconset'); os.mkdir(iconset)
    for points in (16, 32, 128, 256, 512):
        for scale, suffix in ((1, ''), (2, '@2x')):
            icon.resize((points * scale, points * scale), Image.LANCZOS).save(os.path.join(iconset, f'icon_{points}x{points}{suffix}.png'))
    subprocess.run(['iconutil', '-c', 'icns', iconset, '-o', f'{out_dir}/icon.icns'], check=True)
icon.resize((160, 160), Image.LANCZOS).save('src/renderer/logo.png')
print('wrote build/icon.png, build/icon.icns, src/renderer/logo.png')
