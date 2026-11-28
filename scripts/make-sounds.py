#!/usr/bin/env python3
"""Generate the original "Pond" board sound set as 16-bit mono WAV files.

The sounds are synthesised (modal synthesis of struck wood plus a soft marimba
voice). Timing and loudness follow the reference measurements of the Lichess
standard set: a move is a ~70 ms muffled "tock" whose energy sits between
400 Hz and 1.5 kHz and drops ~15 dB within 4 ms; a capture is brighter
(0.8-3 kHz) with a second, quieter contact about 35 ms later.

WAV is used on purpose: unlike MP3 it has no encoder delay, so the sound
starts on the exact frame the piece lands.

    python3 scripts/make-sounds.py public/sound/pond
"""
import math
import struct
import sys
import wave
from pathlib import Path

import numpy as np

SR = 44100
rng = np.random.default_rng(7)


def silence(seconds):
    return np.zeros(int(seconds * SR))


def biquad(x, kind, freq, q=0.707):
    """RBJ cookbook biquad (lowpass/highpass/bandpass)."""
    w0 = 2 * math.pi * freq / SR
    alpha = math.sin(w0) / (2 * q)
    c = math.cos(w0)
    if kind == "lp":
        b = [(1 - c) / 2, 1 - c, (1 - c) / 2]
    elif kind == "hp":
        b = [(1 + c) / 2, -(1 + c), (1 + c) / 2]
    else:  # band-pass, constant 0 dB peak gain
        b = [alpha, 0.0, -alpha]
    a = [1 + alpha, -2 * c, 1 - alpha]
    b = [v / a[0] for v in b]
    a = [1.0, a[1] / a[0], a[2] / a[0]]
    y = np.zeros_like(x)
    x1 = x2 = y1 = y2 = 0.0
    for i, v in enumerate(x):
        out = b[0] * v + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2
        x2, x1, y2, y1 = x1, v, y1, out
        y[i] = out
    return y


def decaying(freq, tau, seconds, phase=0.0):
    t = np.arange(int(seconds * SR)) / SR
    return np.sin(2 * math.pi * freq * t + phase) * np.exp(-t / tau)


def knock(modes, seconds=0.11, noise=0.18, noise_band=(900, 2600), thump=(170, 0.012, 0.25), lowpass=3200,
          attack_ms=0.5):
    """A struck wooden piece: damped modes, a short contact noise and a board thump."""
    n = int(seconds * SR)
    out = np.zeros(n)
    for freq, tau, amp in modes:
        detune = freq * (1 + rng.uniform(-0.004, 0.004))
        out += amp * decaying(detune, tau, seconds, rng.uniform(0, math.pi))
    f, tau, amp = thump
    out += amp * decaying(f, tau, seconds)
    burst = rng.standard_normal(int(0.003 * SR)) * np.hanning(int(0.003 * SR))
    burst = biquad(biquad(np.pad(burst, (0, n - len(burst))), "hp", noise_band[0]), "lp", noise_band[1])
    out += noise * burst / (np.abs(burst).max() + 1e-9)
    attack = int(attack_ms / 1000 * SR)
    out[:attack] *= np.linspace(0, 1, attack) ** 2
    return biquad(out, "lp", lowpass, 0.6)


def mallet(freq, seconds, tau=0.42, amp=1.0, bright=1.0):
    """A soft marimba-like note: fundamental, ~3.9x and ~10x partials."""
    t = np.arange(int(seconds * SR)) / SR
    tone = (np.sin(2 * math.pi * freq * t) * np.exp(-t / tau)
            + 0.22 * bright * np.sin(2 * math.pi * freq * 3.93 * t) * np.exp(-t / (tau * 0.16))
            + 0.06 * bright * np.sin(2 * math.pi * freq * 10.2 * t) * np.exp(-t / (tau * 0.05)))
    attack = int(0.0025 * SR)
    tone[:attack] *= np.linspace(0, 1, attack)
    return amp * tone


def place(*parts):
    """Mix (start_seconds, signal) pairs."""
    end = max(int(start * SR) + len(sig) for start, sig in parts)
    out = np.zeros(end)
    for start, sig in parts:
        i = int(start * SR)
        out[i:i + len(sig)] += sig
    return out


def finish(x, peak):
    x = x - np.mean(x[: min(len(x), 64)]) * 0  # keep DC handling explicit
    fade = int(0.006 * SR)
    x[-fade:] *= np.linspace(1, 0, fade)
    # trim the inaudible tail (below -60 dB)
    level = np.abs(x)
    keep = np.nonzero(level > level.max() * 10 ** (-60 / 20))[0]
    x = x[: keep[-1] + fade] if len(keep) else x
    return x / (np.abs(x).max() + 1e-12) * peak


def move_knock(scale=1.0, bright=1.0):
    return knock([
        (610 * scale, 0.0027, 1.0),
        (880 * scale, 0.0022, 0.75 * bright),
        (1240 * scale, 0.0018, 0.5 * bright),
        (1730 * scale, 0.0014, 0.22 * bright),
        # a quiet resonant tail from the board
        (560 * scale, 0.0110, 0.045),
        (790 * scale, 0.0085, 0.04),
    ], seconds=0.09, noise=0.14, noise_band=(700, 2000), thump=(170, 0.006, 0.15), lowpass=2400)


def capture_knock():
    first = knock([
        (1080, 0.0034, 0.8),
        (1540, 0.0031, 1.0),
        (2060, 0.0027, 0.95),
        (2640, 0.0021, 0.55),
        (860, 0.0042, 0.4),
        (1300, 0.0090, 0.07),
        (1900, 0.0070, 0.05),
    ], seconds=0.09, noise=0.32, noise_band=(1200, 3600), thump=(190, 0.006, 0.12), lowpass=4200)
    second = knock([
        (980, 0.0034, 0.9),
        (1420, 0.0030, 1.0),
        (1960, 0.0026, 0.7),
        (1250, 0.0080, 0.06),
    ], seconds=0.08, noise=0.2, lowpass=3800)
    return place((0, first), (0.034, 0.5 * second))


def write(path, signal):
    data = np.clip(signal, -1, 1)
    frames = b"".join(struct.pack("<h", int(v * 32767)) for v in data)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(frames)


def main(out_dir):
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    note = {"A4": 440.0, "C5": 523.25, "D5": 587.33, "E5": 659.26, "G4": 392.0, "G5": 783.99,
            "C6": 1046.5, "G6": 1567.98, "B4": 493.88, "F4": 349.23}
    sounds = {
        "Move": finish(move_knock(), 0.95),
        "Capture": finish(capture_knock(), 0.95),
        "Castles": finish(place((0, move_knock(0.94)), (0.085, 0.8 * move_knock(1.05, 1.1))), 0.9),
        "Check": finish(place((0, move_knock()), (0.028, 0.2 * mallet(note["B4"] * 2, 0.5, tau=0.18))), 0.95),
        "Checkmate": finish(place(
            (0, move_knock()),
            (0.03, 0.24 * mallet(note["E5"], 0.7, tau=0.30)),
            (0.20, 0.3 * mallet(note["A4"], 0.95, tau=0.45)),
        ), 0.95),
        "Promote": finish(place(
            (0, move_knock()),
            (0.03, 0.22 * mallet(note["C6"], 0.45, tau=0.16)),
            (0.11, 0.22 * mallet(note["G6"], 0.55, tau=0.20)),
        ), 0.95),
        "GenericNotify": finish(place(
            (0, 0.8 * mallet(note["G4"], 0.8, tau=0.32)),
            (0.12, mallet(note["D5"], 0.9, tau=0.38)),
        ), 0.8),
        "Victory": finish(place(
            (0, 0.75 * mallet(note["C5"], 0.6, tau=0.28)),
            (0.09, 0.8 * mallet(note["E5"], 0.6, tau=0.28)),
            (0.18, 0.85 * mallet(note["G5"], 0.7, tau=0.32)),
            (0.30, mallet(note["C6"], 1.1, tau=0.48)),
        ), 0.8),
        "Defeat": finish(place(
            (0, 0.9 * mallet(note["E5"], 0.7, tau=0.30, bright=0.7)),
            (0.16, 0.9 * mallet(note["C5"], 0.7, tau=0.32, bright=0.7)),
            (0.34, mallet(note["A4"], 1.1, tau=0.5, bright=0.6)),
        ), 0.72),
        "Draw": finish(place(
            (0, 0.8 * mallet(note["G4"], 0.9, tau=0.4, bright=0.8)),
            (0.14, 0.8 * mallet(note["D5"], 1.0, tau=0.45, bright=0.8)),
            (0.14, 0.35 * mallet(note["G4"], 1.0, tau=0.45, bright=0.6)),
        ), 0.72),
        "LowTime": finish(place(
            (0, knock([(1250, 0.012, 1.0), (2900, 0.004, 0.3)], seconds=0.08, noise=0.05, lowpass=5000)),
            (0.14, 0.8 * knock([(940, 0.012, 1.0), (2300, 0.004, 0.3)], seconds=0.08, noise=0.05, lowpass=5000)),
        ), 0.7),
        "Error": finish(place(
            (0, knock([(196, 0.03, 1.0), (262, 0.02, 0.5), (420, 0.01, 0.3)], seconds=0.14, noise=0.05,
                      thump=(110, 0.02, 0.3), lowpass=1500)),
        ), 0.6),
        "Confirmation": finish(place((0, 0.6 * mallet(note["D5"], 0.5, tau=0.2))), 0.6),
    }
    for name, signal in sounds.items():
        write(out / f"{name}.wav", signal)
        print(f"{name:14s} {len(signal) / SR * 1000:6.0f} ms")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "public/sound/pond")
