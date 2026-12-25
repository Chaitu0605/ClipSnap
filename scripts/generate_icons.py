"""Generates crisp purple (#8B5CF6) ClipSnap scissors PNG icons (16, 32, 48, 128) using pure stdlib."""
import math
import os
import struct
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "icons")
os.makedirs(OUT_DIR, exist_ok=True)


def write_png(path, w, h, rgba):
    raw = bytearray()
    for y in range(h):
        raw.append(0)
        raw.extend(rgba[y * w * 4 : (y + 1) * w * 4])

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)


def dist_segment(px, py, x1, y1, x2, y2):
    dx, dy = x2 - x1, y2 - y1
    l2 = dx * dx + dy * dy
    if l2 == 0:
        return math.hypot(px - x1, py - y1)
    t = max(0.0, min(1.0, ((px - x1) * dx + (py - y1) * dy) / l2))
    return math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))


def render_icon(size):
    buf = bytearray(size * size * 4)
    rad = size * 0.22
    stroke = max(1.0, size * 0.08)

    for y in range(size):
        for x in range(size):
            nx, ny = (x + 0.5) / size, (y + 0.5) / size
            # Rounded square mask
            cx = max(rad, min(size - rad, x + 0.5))
            cy = max(rad, min(size - rad, y + 0.5))
            in_bg = math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= rad

            r, g, b, a = 0, 0, 0, 0
            if in_bg:
                # Dark charcoal #10141C -> subtle violet glow
                r = int(16 + (139 - 16) * max(0.0, 0.25 - math.hypot(nx - 0.3, ny - 0.25)) * 1.4)
                g = int(20 + (92 - 20) * max(0.0, 0.25 - math.hypot(nx - 0.3, ny - 0.25)) * 1.4)
                b = int(28 + (246 - 28) * max(0.0, 0.25 - math.hypot(nx - 0.3, ny - 0.25)) * 1.6)
                a = 255

                # Scissors rings & crossed blades in #8B5CF6 / #F8FAFC
                d_r1 = abs(math.hypot(nx - 0.30, ny - 0.34) - 0.11)
                d_r2 = abs(math.hypot(nx - 0.30, ny - 0.66) - 0.11)
                d_b1 = dist_segment(nx, ny, 0.38, 0.39, 0.78, 0.66)
                d_b2 = dist_segment(nx, ny, 0.38, 0.61, 0.78, 0.34)
                w = stroke / size
                if d_r1 < w * 0.65 or d_r2 < w * 0.65:
                    r, g, b = 139, 92, 246
                elif d_b1 < w * 0.62 or d_b2 < w * 0.62:
                    r, g, b = 248, 250, 252

            idx = (y * size + x) * 4
            buf[idx : idx + 4] = bytes((min(255, r), min(255, g), min(255, b), a))

    write_png(os.path.join(OUT_DIR, f"icon{size}.png"), size, size, buf)


for s in (16, 32, 48, 128):
    render_icon(s)
print("Generated ClipSnap icons:", [16, 32, 48, 128])
