"""Generate anti-aliased PNG icons for the Outlier Chrome extension using pure Python."""

import math
import os
import struct
import zlib


def write_png(path: str, width: int, height: int, rgba_bytes: bytes) -> None:
    def chunk(chunk_type: bytes, data: bytes) -> bytes:
        body = chunk_type + data
        return (
            struct.pack(">I", len(data))
            + body
            + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)
        )

    raw_rows = []
    stride = width * 4
    for y in range(height):
        raw_rows.append(b"\x00" + rgba_bytes[y * stride : (y + 1) * stride])
    compressed = zlib.compress(b"".join(raw_rows), level=9)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", compressed)
        + chunk(b"IEND", b"")
    )
    with open(path, "wb") as f:
        f.write(png)


def sd_rounded_box(px: float, py: float, bx: float, by: float, r: float) -> float:
    qx = abs(px) - bx + r
    qy = abs(py) - by + r
    return (
        math.hypot(max(qx, 0.0), max(qy, 0.0))
        + min(max(qx, qy), 0.0)
        - r
    )


def sd_segment(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    pax, pay = px - ax, py - ay
    bax, bay = bx - ax, by - ay
    denom = bax * bax + bay * bay
    h = max(0.0, min(1.0, (pax * bax + pay * bay) / denom)) if denom else 0.0
    return math.hypot(pax - bax * h, pay - bay * h)


def blend(dst, src_rgb, src_a):
    if src_a <= 0.0:
        return dst
    dr, dg, db, da = dst
    sr, sg, sb = src_rgb
    out_a = src_a + da * (1.0 - src_a)
    if out_a <= 0.0:
        return (0.0, 0.0, 0.0, 0.0)
    out_r = (sr * src_a + dr * da * (1.0 - src_a)) / out_a
    out_g = (sg * src_a + dg * da * (1.0 - src_a)) / out_a
    out_b = (sb * src_a + db * da * (1.0 - src_a)) / out_a
    return (out_r, out_g, out_b, out_a)


def sample_icon(nx: float, ny: float) -> tuple[float, float, float, float]:
    """Evaluate icon color in normalized 0..128 coordinates."""
    # Deep slate rounded square background
    d_box = sd_rounded_box(nx - 64.0, ny - 64.0, 58.0, 58.0, 28.0)
    if d_box > 1.0:
        return (0.0, 0.0, 0.0, 0.0)

    aa = max(0.0, min(1.0, 0.5 - d_box))
    col = (17 / 255.0, 24 / 255.0, 39 / 255.0, aa)  # #111827

    # Subtle inner hairline border for crispness on dark toolbars
    border_a = max(0.0, min(1.0, 1.0 - abs(d_box + 1.4))) * 0.14 * aa
    col = blend(col, (1.0, 1.0, 1.0), border_a)

    # Trajectory connector from baseline cluster to breakout outlier
    d_line = sd_segment(nx, ny, 56.0, 82.0, 88.0, 40.0) - 2.4
    if d_line < 1.0:
        a = max(0.0, min(1.0, 0.5 - d_line)) * 0.45 * aa
        col = blend(col, (225 / 255.0, 29 / 255.0, 72 / 255.0), a)

    # Baseline cluster dots
    baseline_dots = [
        (34.0, 88.0, 7.5, (71 / 255.0, 85 / 255.0, 105 / 255.0)),
        (56.0, 82.0, 7.5, (71 / 255.0, 85 / 255.0, 105 / 255.0)),
        (76.0, 91.0, 7.5, (71 / 255.0, 85 / 255.0, 105 / 255.0)),
        (44.0, 66.0, 6.5, (51 / 255.0, 65 / 255.0, 85 / 255.0)),
    ]
    for cx, cy, r, rgb in baseline_dots:
        d = math.hypot(nx - cx, ny - cy) - r
        if d < 1.0:
            a = max(0.0, min(1.0, 0.5 - d)) * aa
            col = blend(col, rgb, a)

    # Breakout outlier halo
    d_halo = math.hypot(nx - 88.0, ny - 40.0) - 22.0
    if d_halo < 1.0:
        a = max(0.0, min(1.0, 0.5 - d_halo)) * 0.24 * aa
        col = blend(col, (225 / 255.0, 29 / 255.0, 72 / 255.0), a)

    # Breakout outlier primary dot (#E11D48)
    d_core = math.hypot(nx - 88.0, ny - 40.0) - 13.5
    if d_core < 1.0:
        a = max(0.0, min(1.0, 0.5 - d_core)) * aa
        col = blend(col, (225 / 255.0, 29 / 255.0, 72 / 255.0), a)

    # Crisp inner spark (#FFF1F2)
    d_spark = math.hypot(nx - 88.0, ny - 40.0) - 5.0
    if d_spark < 1.0:
        a = max(0.0, min(1.0, 0.5 - d_spark)) * aa
        col = blend(col, (1.0, 241 / 255.0, 242 / 255.0), a)

    return col


def render_icon(size: int) -> bytes:
    samples = 4
    buf = bytearray(size * size * 4)
    scale = 128.0 / size
    idx = 0
    for y in range(size):
        for x in range(size):
            r_acc = g_acc = b_acc = a_acc = 0.0
            for sy in range(samples):
                for sx in range(samples):
                    nx = (x + (sx + 0.5) / samples) * scale
                    ny = (y + (sy + 0.5) / samples) * scale
                    r, g, b, a = sample_icon(nx, ny)
                    r_acc += r * a
                    g_acc += g * a
                    b_acc += b * a
                    a_acc += a
            inv = 1.0 / (samples * samples)
            a_out = a_acc * inv
            if a_out > 0.0:
                r_out = r_acc * inv / a_out
                g_out = g_acc * inv / a_out
                b_out = b_acc * inv / a_out
            else:
                r_out = g_out = b_out = 0.0
            buf[idx] = max(0, min(255, int(round(r_out * 255))))
            buf[idx + 1] = max(0, min(255, int(round(g_out * 255))))
            buf[idx + 2] = max(0, min(255, int(round(b_out * 255))))
            buf[idx + 3] = max(0, min(255, int(round(a_out * 255))))
            idx += 4
    return bytes(buf)


def main() -> None:
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    icons_dir = os.path.join(root, "icons")
    os.makedirs(icons_dir, exist_ok=True)
    for size in (16, 32, 48, 128):
        out_path = os.path.join(icons_dir, f"icon-{size}.png")
        write_png(out_path, size, size, render_icon(size))
        print(f"Generated {out_path}")


if __name__ == "__main__":
    main()
