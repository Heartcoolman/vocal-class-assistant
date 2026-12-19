"""Draw the app icon and write build/icon.png, build/icon.icns, build/icon.ico."""
import os
import shutil
import subprocess
import tempfile
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'build')
S = 4096  # supersampled canvas for 1024 px output
SUN = (255, 207, 63, 255)
SUN_DARK = (247, 168, 40, 255)
NAVY = (15, 23, 48, 255)


def draw(pad_ratio):
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    pad = int(S * pad_ratio)
    box = (pad, pad, S - pad, S - pad)
    side = box[2] - box[0]
    # vertical gradient square
    grad = Image.new('RGBA', (side, side))
    gd = ImageDraw.Draw(grad)
    for y in range(side):
        t = y / side
        c = tuple(int(SUN[i] * (1 - t) + SUN_DARK[i] * t) for i in range(4))
        gd.line([(0, y), (side, y)], fill=c)
    mask = Image.new('L', (side, side), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, side - 1, side - 1), radius=int(side * 0.225), fill=255)
    img.paste(grad, (pad, pad), mask)

    # beamed eighth notes (same shape as the in-app brand mark)
    u = side / 24.0
    ox, oy = pad, pad

    def p(x, y):
        return (ox + x * u, oy + y * u)

    stem = 1.9 * u
    d.polygon([p(8.2, 6.5), p(19.2, 4.0), p(19.2, 7.0), p(8.2, 9.5)], fill=NAVY)
    d.rectangle([p(8.2, 6.5), (ox + 8.2 * u + stem, oy + 18.5 * u)], fill=NAVY)
    d.rectangle([(ox + 19.2 * u - stem, oy + 4.0 * u), p(19.2, 16.3)], fill=NAVY)
    for cx, cy in ((6.6, 18.5), (16.6, 16.3)):
        d.ellipse([p(cx - 3.0, cy - 2.4), p(cx + 3.0, cy + 2.4)], fill=NAVY)
    return img


def main():
    os.makedirs(OUT, exist_ok=True)
    mac = draw(0.098).resize((1024, 1024), Image.LANCZOS)  # macOS grid: 824 px body in 1024 canvas
    mac.save(os.path.join(OUT, 'icon.png'))
    win = draw(0.02).resize((1024, 1024), Image.LANCZOS)
    win.save(os.path.join(OUT, 'icon.ico'), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    tmp = tempfile.mkdtemp()
    iconset = os.path.join(tmp, 'icon.iconset')
    os.makedirs(iconset)
    for size in (16, 32, 128, 256, 512):
        mac.resize((size, size), Image.LANCZOS).save(os.path.join(iconset, f'icon_{size}x{size}.png'))
        mac.resize((size * 2, size * 2), Image.LANCZOS).save(os.path.join(iconset, f'icon_{size}x{size}@2x.png'))
    subprocess.run(['iconutil', '-c', 'icns', iconset, '-o', os.path.join(OUT, 'icon.icns')], check=True)
    shutil.rmtree(tmp)
    print('icons written to', OUT)


if __name__ == '__main__':
    main()
