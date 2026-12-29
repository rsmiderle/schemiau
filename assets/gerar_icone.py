"""Gera o ícone de gatinho do XSD Viewer (assets/gatinho.ico e assets/gatinho64.rgba).

Só usa a biblioteca padrão: desenha por geometria com supersampling e grava PNGs dentro do .ico.
Uso: python assets/gerar_icone.py
"""
import math
import os
import struct
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))

FUR = (247, 160, 72)       # laranja
FUR_DARK = (214, 118, 40)  # listras / contorno
INNER = (255, 190, 200)    # rosa da orelha
EYE = (40, 44, 52)
WHITE = (255, 255, 255)
NOSE = (232, 96, 120)
LINE = (90, 60, 40)


def in_tri(px, py, a, b, c):
    def s(p1, p2, p3):
        return (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1])
    d1, d2, d3 = s((px, py), a, b), s((px, py), b, c), s((px, py), c, a)
    neg = d1 < 0 or d2 < 0 or d3 < 0
    pos = d1 > 0 or d2 > 0 or d3 > 0
    return not (neg and pos)


def in_ell(px, py, cx, cy, rx, ry):
    return ((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2 <= 1


def near_seg(px, py, a, b, w):
    ax, ay = a; bx, by = b
    dx, dy = bx - ax, by - ay
    t = max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy)) <= w


def sample(x, y):
    """Cor (r,g,b,a) no ponto (x,y) em coordenadas 0..1."""
    # olhos (por cima de tudo)
    for ex in (0.36, 0.64):
        if in_ell(x, y, ex - 0.025, 0.535, 0.022, 0.025):
            return WHITE + (255,)
        if in_ell(x, y, ex, 0.56, 0.065, 0.08):
            return EYE + (255,)
    # nariz
    if in_tri(x, y, (0.46, 0.64), (0.54, 0.64), (0.5, 0.69)):
        return NOSE + (255,)
    # boca
    if near_seg(x, y, (0.5, 0.69), (0.5, 0.72), 0.008) or near_seg(x, y, (0.5, 0.72), (0.45, 0.75), 0.008) \
            or near_seg(x, y, (0.5, 0.72), (0.55, 0.75), 0.008):
        return LINE + (255,)
    # bigodes
    for (a, b) in [((0.30, 0.66), (0.06, 0.62)), ((0.30, 0.70), (0.06, 0.73)),
                   ((0.70, 0.66), (0.94, 0.62)), ((0.70, 0.70), (0.94, 0.73))]:
        if near_seg(x, y, a, b, 0.009):
            return LINE + (255,)
    # parte interna das orelhas
    if in_tri(x, y, (0.18, 0.40), (0.20, 0.13), (0.38, 0.30)) or in_tri(x, y, (0.82, 0.40), (0.80, 0.13), (0.62, 0.30)):
        return INNER + (255,)
    # orelhas
    ear = in_tri(x, y, (0.10, 0.48), (0.16, 0.04), (0.46, 0.30)) or in_tri(x, y, (0.90, 0.48), (0.84, 0.04), (0.54, 0.30))
    head = in_ell(x, y, 0.5, 0.6, 0.42, 0.36)
    if head or ear:
        # listras na testa
        for sx in (0.42, 0.5, 0.58):
            if near_seg(x, y, (sx, 0.26), (sx, 0.36), 0.018) and head:
                return FUR_DARK + (255,)
        # contorno
        if head and not in_ell(x, y, 0.5, 0.6, 0.40, 0.34) and not ear:
            return FUR_DARK + (255,)
        return FUR + (255,)
    return (0, 0, 0, 0)


def render(size, ss=4):
    px = bytearray()
    for j in range(size):
        for i in range(size):
            acc = [0, 0, 0, 0]
            for sj in range(ss):
                for si in range(ss):
                    r, g, b, a = sample((i + (si + .5) / ss) / size, (j + (sj + .5) / ss) / size)
                    acc[0] += r * a; acc[1] += g * a; acc[2] += b * a; acc[3] += a
            n = ss * ss
            a = acc[3] / n
            if a == 0:
                px += b"\0\0\0\0"
            else:
                px += bytes([round(acc[0] / acc[3]), round(acc[1] / acc[3]), round(acc[2] / acc[3]), round(a)])
    return bytes(px)


def png(size, rgba):
    raw = b"".join(b"\0" + rgba[y * size * 4:(y + 1) * size * 4] for y in range(size))
    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def main():
    sizes = [16, 24, 32, 48, 64, 128, 256]
    imgs = {s: render(s) for s in sizes}
    pngs = [png(s, imgs[s]) for s in sizes]
    header = struct.pack("<HHH", 0, 1, len(sizes))
    off = 6 + 16 * len(sizes)
    entries = b""
    for s, data in zip(sizes, pngs):
        entries += struct.pack("<BBBBHHII", s % 256, s % 256, 0, 0, 1, 32, len(data), off)
        off += len(data)
    with open(os.path.join(HERE, "gatinho.ico"), "wb") as f:
        f.write(header + entries + b"".join(pngs))
    with open(os.path.join(HERE, "gatinho64.rgba"), "wb") as f:
        f.write(imgs[64])
    with open(os.path.join(HERE, "gatinho256.png"), "wb") as f:
        f.write(pngs[-1])
    print("ok")


if __name__ == "__main__":
    main()
