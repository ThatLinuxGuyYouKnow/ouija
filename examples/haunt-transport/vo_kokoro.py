#!/usr/bin/env python3
"""Kokoro (local, free) voiceover for haunt.mp4. Run with the myvenv python:
   /home/alabi-ayobami/myvenv/bin/python examples/haunt-transport/vo_kokoro.py [voice]
   Output: haunt-vo-kokoro.mp4 (repo root; video untouched, narration added)
"""
import os
import subprocess
import sys

import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro

APP = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(APP))
VIDEO = os.path.join(ROOT, "haunt.mp4")
SEGMENTS = os.path.join(APP, "vo-segments.txt")
WORK = os.path.join(APP, "vo-work-kokoro")
OUT = os.path.join(ROOT, "haunt-vo-kokoro.mp4")
MODEL = os.path.expanduser("~/.cache/kokoro-onnx/kokoro-v1.0.onnx")
VOICES = os.path.expanduser("~/.cache/kokoro-onnx/voices-v1.0.bin")
VOICE = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("KOKORO_VOICE", "af_heart")

os.makedirs(WORK, exist_ok=True)

segs = []
with open(SEGMENTS) as f:
    for line in f:
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        start, text = line.split("|", 1)
        segs.append((float(start), text))

print(f"Loading Kokoro ({VOICE}) ...", flush=True)
kokoro = Kokoro(MODEL, VOICES)

delayed = []
for i, (start, text) in enumerate(segs):
    print(f"[{i + 1} @ {start}s] {text}", flush=True)
    samples, sr = kokoro.create(text, voice=VOICE, speed=1.0, lang="en-us")
    raw = os.path.join(WORK, f"seg-{i + 1:02d}.wav")
    sf.write(raw, np.asarray(samples), sr)
    out = os.path.join(WORK, f"delayed-{i + 1:02d}.m4a")
    ms = int(start * 1000)
    subprocess.run(
        ["ffmpeg", "-nostdin", "-y", "-v", "error", "-i", raw, "-c:a", "aac", out],
        check=True,
    )
    delayed.append((out, ms))

inputs, filt = [], ""
for j, (_, ms) in enumerate(delayed):
    inputs += ["-i", delayed[j][0]]
    filt += f"[{j}:a]adelay={ms}|{ms}[a{j + 1}];"
filt += "".join(f"[a{j + 1}]" for j in range(len(delayed)))

dur = subprocess.run(
    ["ffprobe", "-v", "error", "-show_entries", "format=duration",
     "-of", "csv=p=0", VIDEO],
    capture_output=True, text=True, check=True,
).stdout.strip()

full = os.path.join(WORK, "vo-full.m4a")
subprocess.run(
    ["ffmpeg", "-nostdin", "-y", "-v", "error", *inputs,
     "-filter_complex", f"{filt}amix=inputs={len(delayed)}:normalize=0,volume=1.2,apad[aout]",
     "-map", "[aout]", "-c:a", "aac", "-t", dur, full],
    check=True,
)
subprocess.run(
    ["ffmpeg", "-nostdin", "-y", "-v", "error", "-i", VIDEO, "-i", full,
     "-map", "0:v", "-map", "1:a", "-c:a", "aac",
     "-movflags", "+faststart", "-shortest", OUT],
    check=True,
)
print(f"Wrote {OUT}", flush=True)
