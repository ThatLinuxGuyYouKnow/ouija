#!/usr/bin/env python3
"""Build examples/haunt-transport/ouija.gif — OUIJA text in Creepster + animated working board."""
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import math, os

BASE = os.path.dirname(os.path.abspath(__file__)) if "__file__" in dir() else os.getcwd()
FONT_DIR = "/home/alabi-ayobami/seance/examples/haunt-transport/fonts"
OUT = "/home/alabi-ayobami/seance/examples/haunt-transport/ouija.gif"

W, H = 600, 380
CREEP = ImageFont.truetype(os.path.join(FONT_DIR, "creepster.ttf"), 96)
CINZEL_SM = ImageFont.truetype(os.path.join(FONT_DIR, "cinzel-700.ttf"), 22)
CINZEL_MD = ImageFont.truetype(os.path.join(FONT_DIR, "cinzel-700.ttf"), 26)
MONO = ImageFont.truetype(os.path.join(FONT_DIR, "spacemono-400.ttf"), 15)

# Board geometry (in final GIF coords)
BOARD = (60, 130, 540, 350)  # x0,y0,x1,y1

LETTERS_ROW1 = "ABCDEFGHIJKLM"
LETTERS_ROW2 = "NOPQRSTUVWXYZ"
DIGITS = "1234567890"

def lerp(a, b, t): return a + (b - a) * t

def text_center(draw, xy, s, font, fill):
    bbox = draw.textbbox((0, 0), s, font=font)
    w = bbox[2] - bbox[0]; h = bbox[3] - bbox[1]
    draw.text((xy[0] - w / 2, xy[1] - h / 2), s, font=font, fill=fill)

def board_letter_pos(ch):
    x0, y0, x1, y1 = BOARD
    if ch in LETTERS_ROW1:
        i = LETTERS_ROW1.index(ch); n = len(LETTERS_ROW1)
        x = lerp(x0 + 45, x1 - 45, i / (n - 1))
        # gentle arc
        y = y0 + 78 - math.sin(math.pi * i / (n - 1)) * 14
        return (x, y)
    if ch in LETTERS_ROW2:
        i = LETTERS_ROW2.index(ch); n = len(LETTERS_ROW2)
        x = lerp(x0 + 45, x1 - 45, i / (n - 1))
        y = y0 + 118 - math.sin(math.pi * i / (n - 1)) * 10
        return (x, y)
    if ch in DIGITS:
        i = DIGITS.index(ch); n = len(DIGITS)
        x = lerp(x0 + 110, x1 - 110, i / (n - 1))
        return (x, y0 + 158)
    if ch == "YES": return (x0 + 70, y0 + 52)
    if ch == "NO": return (x1 - 70, y0 + 52)
    if ch == "BYE": return ((x0 + x1) / 2, y1 - 28)
    return ((x0 + x1) / 2, (y0 + y1) / 2)

def draw_planchette(base, cx, cy, glow):
    d = ImageDraw.Draw(base, "RGBA")
    # glow halo
    for r, a in ((34, 60 + glow), (26, 90 + glow)):
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(224, 36, 58, max(0, min(160, a))))
    # wooden triangle planchette with eye hole
    pts = [(cx, cy - 26), (cx + 24, cy + 16), (cx - 24, cy + 16)]
    d.polygon(pts, fill=(244, 236, 224, 235), outline=(193, 18, 31, 255))
    d.ellipse([cx - 9, cy - 8, cx + 9, cy + 10], fill=(11, 6, 16, 255), outline=(193, 18, 31, 255))
    d.ellipse([cx - 4, cy - 3, cx + 4, cy + 5], fill=(157, 255, 63, 230))

def render_frame(t, plan_pos, flick):
    # bg: vertical gradient #2a0f2f -> #1a0a22 -> #3a0a18
    img = Image.new("RGB", (W, H))
    d = ImageDraw.Draw(img)
    for y in range(H):
        k = y / H
        if k < 0.55:
            c0, c1 = (42, 15, 47), (26, 10, 34)
            f = k / 0.55
        else:
            c0, c1 = (26, 10, 34), (58, 10, 24)
            f = (k - 0.55) / 0.45
        d.line([(0, y), (W, y)], fill=tuple(int(lerp(a, b, f)) for a, b in zip(c0, c1)))
    # moon
    d.ellipse([478, 18, 558, 98], fill=(233, 176, 138))
    d.ellipse([470, 10, 550, 90], fill=(42, 15, 47))  # crescent cut? keep subtle
    d.ellipse([478, 18, 558, 98], fill=(233, 176, 138, 255))
    # vignette dots (bats)
    for bx, by, s in ((90, 60, 1.0), (150, 90, 0.7), (440, 110, 0.8)):
        ox = math.sin(t * 2 + bx) * 8
        d.text((bx + ox, by), "v", fill=(0, 0, 0))

    # Title OUIJA with flickering blood glow
    glow = int(120 + 90 * flick)
    glow_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow_layer)
    title = "OUIJA"
    # letter-spacing: draw per-letter
    sizes = [gd.textbbox((0, 0), ch, font=CREEP) for ch in title]
    widths = [b[2] - b[0] for b in sizes]
    tracking = 10
    total = sum(widths) + tracking * (len(title) - 1)
    x = (W - total) / 2
    y_title = 18
    for ch, wch in zip(title, widths):
        for dx, dy in ((-2, 0), (2, 0), (0, 2), (0, -2)):
            gd.text((x + dx, y_title + dy), ch, font=CREEP, fill=(224, 36, 58, glow))
        x += wch + tracking
    glow_layer = glow_layer.filter(ImageFilter.GaussianBlur(6))
    img = Image.alpha_composite(img.convert("RGBA"), glow_layer).convert("RGB")
    d = ImageDraw.Draw(img)
    x = (W - total) / 2
    for ch, wch in zip(title, widths):
        d.text((x, y_title), ch, font=CREEP, fill=(244, 236, 224))
        x += wch + tracking
    # subtitle
    text_center(d, (W / 2, 112), "· CASTLE OUIJA · 100% OFFLINE ·", MONO, (185, 163, 196))

    # Board
    x0, y0, x1, y1 = BOARD
    d.rounded_rectangle(BOARD, radius=18, fill=(26, 13, 34), outline=(224, 36, 58), width=3)
    d.rounded_rectangle([x0 + 8, y0 + 8, x1 - 8, y1 - 8], radius=13, outline=(122, 26, 58), width=1)
    # sun/moon deco
    text_center(d, (x0 + 70, y0 + 52), "YES", CINZEL_MD, (157, 255, 63))
    text_center(d, (x1 - 70, y0 + 52), "NO", CINZEL_MD, (157, 255, 63))
    for ch in LETTERS_ROW1 + LETTERS_ROW2:
        px, py = board_letter_pos(ch)
        text_center(d, (px, py), ch, CINZEL_SM, (244, 236, 224))
    for ch in DIGITS:
        px, py = board_letter_pos(ch)
        text_center(d, (px, py), ch, CINZEL_SM, (255, 166, 61))
    text_center(d, board_letter_pos("BYE"), "GOODBYE", CINZEL_MD, (255, 143, 163))
    # planchette
    overlay = img.convert("RGBA")
    draw_planchette(overlay, plan_pos[0], plan_pos[1], int(40 * flick))
    img = overlay.convert("RGB")
    return img

# Choreography: spell O-U-I-J-A then rest on GOODBYE, with pauses
word = ["O", "U", "I", "J", "A", "BYE"]
targets = [board_letter_pos(c if c != "BYE" else "BYE") for c in word]
# keyframes: hold each letter ~4 frames, glide 6 frames between
frames, durations = [], []
pos = targets[0]
N_HOLD, N_GLIDE = 5, 7
seq = []
for i, tgt in enumerate(targets):
    if i > 0:
        start = targets[i - 1]
        for g in range(N_GLIDE):
            f = (g + 1) / (N_GLIDE + 1)
            ease = f * f * (3 - 2 * f)  # smoothstep
            seq.append((lerp(start[0], tgt[0], ease), lerp(start[1], tgt[1], ease), "glide"))
    for h in range(N_HOLD):
        seq.append((tgt[0], tgt[1], "hold"))
# closing: glide back to O for seamless loop
for g in range(N_GLIDE):
    f = (g + 1) / (N_GLIDE + 1)
    ease = f * f * (3 - 2 * f)
    seq.append((lerp(targets[-1][0], targets[0][0], ease), lerp(targets[-1][1], targets[0][1], ease), "glide"))

ims = []
for idx, (px, py, kind) in enumerate(seq):
    flick = 0.5 + 0.5 * math.sin(idx * 0.7) * (0.4 if kind == "glide" else 1.0)
    bob = math.sin(idx * 0.9) * 2
    ims.append(render_frame(idx * 0.35, (px, py + bob), flick))
    frames.append("h" if kind == "hold" else "g")

# durations: holds longer so letters read, glides snappier
durations = [260 if k == "h" else 110 for k in frames]
ims[0].save(OUT, save_all=True, append_images=ims[1:], duration=durations, loop=0, optimize=True)
print(f"wrote {OUT} {len(ims)} frames size {os.path.getsize(OUT)} bytes")
