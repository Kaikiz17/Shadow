#!/usr/bin/env python3
"""Draw Shadow's mark: a dark field and a crescent, padded for maskable icons."""

import struct
import zlib
from pathlib import Path


def chunk(tag: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)


def write_png(path: Path, size: int) -> None:
    raw = bytearray()
    for y in range(size):
        raw.append(0)
        for x in range(size):
            raw.extend(pixel(x, y, size))
    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(bytes(raw), 9))
    png += chunk(b"IEND", b"")
    path.write_bytes(png)


def pixel(x: int, y: int, size: int) -> tuple[int, int, int, int]:
    bg = (18, 19, 15, 255)
    ink = (243, 239, 228, 255)
    cx = cy = (size - 1) / 2
    dx = x - cx
    dy = y - cy
    r = (dx * dx + dy * dy) ** 0.5
    outer = size * 0.28
    hole_r = size * 0.22
    hole_x = cx + size * 0.08
    hole = ((x - hole_x) ** 2 + (y - cy) ** 2) ** 0.5
    if r <= outer and hole > hole_r:
        return ink
    return bg


def main() -> None:
    out = Path(__file__).resolve().parents[1] / "public" / "icons"
    out.mkdir(parents=True, exist_ok=True)
    write_png(out / "icon-192.png", 192)
    write_png(out / "icon-512.png", 512)
    write_png(out / "apple-touch-icon.png", 180)


if __name__ == "__main__":
    main()
