#!/usr/bin/env python3
"""Generate Agent Pixel PWA icons (pure stdlib, no Pillow needed).

Usage:  python scripts/gen-icons.py
Writes: ui/icon-192.png, ui/icon-512.png, ui/icon-maskable-512.png, ui/apple-touch-icon.png
"""
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "ui"

ROBOT = [
    ".......AA.......",
    ".......HH.......",
    "....KKKKKKKK....",
    "...KHHHHHHHHK...",
    "...KHHHHHHHHK...",
    "...KAAAAAAAAK...",
    "...KAEAAAAEAK...",
    "...KAAAAAAAAK...",
    "....KKKKKKKK....",
    "....KHHHHHHK....",
    "...KHHHHHHHHK...",
    "...KHhAAAAhHK...",
    "....KHHHHHHK....",
    "....KBBKKBBK....",
    "....KBBKKBBK....",
    "....KCCKKCCK....",
]
PAL = {
    "K": (11, 16, 38),
    "H": (59, 130, 246),
    "h": (29, 78, 216),
    "A": (34, 211, 238),
    "B": (30, 58, 138),
    "C": (203, 213, 225),
    "E": (255, 255, 255),
    "Y": (250, 204, 21),
}
BG = (6, 9, 24)
GRID = (13, 20, 48)
BORDER = (36, 49, 102)
PLATFORM = (251, 191, 36)


def png_bytes(width, height, rgb):
    """Encode an RGB buffer as PNG."""
    raw = bytearray()
    for y in range(height):
        raw.append(0)
        raw.extend(rgb[y * width * 3:(y + 1) * width * 3])

    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + chunk(b"IEND", b"")
    )


def make_icon(size, maskable=False):
    img = bytearray(size * size * 3)
    for i in range(size * size):
        img[i * 3:i * 3 + 3] = bytes(BG)

    def rect(x, y, w, h, color):
        x0, y0 = max(0, int(x)), max(0, int(y))
        x1, y1 = min(size, int(x + w)), min(size, int(y + h))
        if x1 <= x0 or y1 <= y0:
            return
        row = bytes(color) * (x1 - x0)
        for yy in range(y0, y1):
            off = (yy * size + x0) * 3
            img[off:off + len(row)] = row

    # subtle pixel grid
    step = max(4, size // 16)
    for g in range(step, size, step):
        rect(g, 0, 1, size, GRID)
        rect(0, g, size, 1, GRID)
    # soft centre glow (nested rings)
    cx, cy = size / 2, size / 2
    for r in range(int(size * 0.46), 0, -max(1, size // 48)):
        shade = (10, 22, 50) if r > size * 0.3 else (13, 30, 66)
        rect(cx - r, cy - r, 2 * r, 2 * r, shade)

    # frame
    if not maskable:
        bw = max(3, size // 40)
        rect(0, 0, size, bw, BORDER)
        rect(0, size - bw, size, bw, BORDER)
        rect(0, 0, bw, size, BORDER)
        rect(size - bw, 0, bw, size, BORDER)

    # pixel character
    scale = max(1, round(size * (0.44 if maskable else 0.54) / 16))
    sw = 16 * scale
    x0 = (size - sw) // 2
    y0 = (size - sw) // 2 - int(size * 0.02)
    for ry, row in enumerate(ROBOT):
        for rx, ch in enumerate(row):
            if ch == ".":
                continue
            rect(x0 + rx * scale, y0 + ry * scale, scale, scale, PAL[ch])

    # platform under the feet
    feet_y = y0 + sw + max(2, scale // 2)
    seg = max(2, scale)
    gap = max(1, scale // 3)
    px = x0 + int(sw * 0.06)
    while px < x0 + sw - int(sw * 0.06):
        rect(px, feet_y, seg, max(2, scale // 2), PLATFORM)
        px += seg + gap
    rect(x0 + int(sw * 0.04), feet_y + max(2, scale // 2), sw - int(sw * 0.08), max(2, scale // 4), (0, 0, 0))

    # stars
    stars = [(0.16, 0.2, 2), (0.82, 0.16, 2), (0.24, 0.78, 1), (0.76, 0.8, 1), (0.6, 0.1, 1), (0.9, 0.55, 1)]
    for fx, fy, fs in stars:
        s = max(1, scale // fs)
        rect(fx * size, fy * size, s, s, (255, 255, 255))

    return png_bytes(size, size, img)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    targets = [
        ("icon-512.png", 512, False),
        ("icon-maskable-512.png", 512, True),
        ("icon-192.png", 192, False),
        ("apple-touch-icon.png", 180, False),
    ]
    for name, size, maskable in targets:
        data = make_icon(size, maskable)
        (OUT / name).write_bytes(data)
        print(f"wrote ui/{name} ({len(data)} bytes)")


if __name__ == "__main__":
    main()
