"""Draw the app icons (a tram front on a dark-blue square) as PNG, standard library only.

Usage: python3 tools/make-icons.py   (writes icons/*.png)
"""

import struct
import zlib
from pathlib import Path

BG = (11, 29, 51)
TRAM = (200, 30, 40)
WINDOW = (243, 246, 251)
LIGHT = (242, 177, 52)


def inside_round_rect(x, y, x0, y0, x1, y1, r):
    if not (x0 <= x <= x1 and y0 <= y <= y1):
        return False
    cx = min(max(x, x0 + r), x1 - r)
    cy = min(max(y, y0 + r), y1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def pixel(u, v):
    """Colour at normalised coordinates u, v in [0, 1)."""
    # Pantograph.
    if 0.47 <= u <= 0.53 and 0.10 <= v <= 0.20:
        return WINDOW
    if 0.38 <= u <= 0.62 and 0.10 <= v <= 0.13:
        return WINDOW
    # Body with windscreen and two lights.
    if inside_round_rect(u, v, 0.26, 0.20, 0.74, 0.80, 0.08):
        if inside_round_rect(u, v, 0.32, 0.27, 0.68, 0.52, 0.04):
            return WINDOW
        for lx in (0.36, 0.64):
            if (u - lx) ** 2 + (v - 0.68) ** 2 <= 0.035 ** 2:
                return LIGHT
        return TRAM
    # Wheels and rail.
    if 0.30 <= u <= 0.40 and 0.80 <= v <= 0.85 or 0.60 <= u <= 0.70 and 0.80 <= v <= 0.85:
        return WINDOW
    if 0.18 <= u <= 0.82 and 0.86 <= v <= 0.88:
        return WINDOW
    return BG


def png(size):
    ss = 3  # supersampling for smooth edges
    rows = []
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            acc = [0, 0, 0]
            for sy in range(ss):
                for sx in range(ss):
                    c = pixel((x + (sx + 0.5) / ss) / size, (y + (sy + 0.5) / ss) / size)
                    for i in range(3):
                        acc[i] += c[i]
            row += bytes(round(a / (ss * ss)) for a in acc)
        rows.append(bytes(row))

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(b"".join(rows), 9)) + chunk(b"IEND", b"")


if __name__ == "__main__":
    out = Path(__file__).resolve().parent.parent / "icons"
    out.mkdir(exist_ok=True)
    for name, size in (("icon-192.png", 192), ("icon-512.png", 512), ("apple-touch-icon.png", 180)):
        (out / name).write_bytes(png(size))
        print("wrote", out / name)
