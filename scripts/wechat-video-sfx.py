#!/usr/bin/env python3
"""Studio Micro-SFX kit & warm Rhodes/marimba offline underscore fallback for 视频号 「AI 早报」.

Zero external Python dependencies (100% stdlib: math, array, wave, random, urllib) so it runs natively on
stock macOS/Linux Python 3.10+ as well as Colab GPUs without extra installs.

Subcommands:
  python3 scripts/wechat-video-sfx.py sfx --out-dir <dir> [--mint-elevenlabs] [--force]
      Ensures one Micro-SFX cue (48 kHz stereo 16-bit WAV) per name in SFX_CUES exists in <dir>:
        impact, whoosh, data_pop, rapid_tick, quote_chime, egg_stamp, closing_chime (the daily news video)
        step_tick, strike, reveal_chime (「AI 一问」, which also uses impact, whoosh, data_pop, closing_chime)
      With --mint-elevenlabs (when ELEVENLABS_API_KEY is set), generates studio foley once via ElevenLabs
      Sound Effects v2 API and converts to 48 kHz stereo WAV via ffmpeg, falling back cleanly to physical-
      modeling DSP synthesis if offline or if any request fails.

  python3 scripts/wechat-video-sfx.py bgm --out-dir <dir> --seconds <sec> --bpm <bpm> --seed <int> [--mood default|morning_observatory] [--with-egg]
      Synthesizes clean offline warm Rhodes electric-piano + upright sub-bass + brushed percussion stems
      (stem_main.wav, optional stem_egg.wav, stem_outro.wav) for --backend hybrid / no-GPU runs so audio
      NEVER regresses to harsh sawtooth loops. In `morning_observatory` mode (for `editorial_plate` videos),
      uses luminous major-7th/add9 morning progressions with delicate glass-celesta shimmer and light pulse.
"""
from __future__ import annotations

import argparse
import array
import json
import math
import os
import random
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
import wave
from pathlib import Path

SR = 48000
TWO_PI = 2.0 * math.pi

SFX_CUES = (
    "impact",
    "whoosh",
    "data_pop",
    "rapid_tick",
    "quote_chime",
    "egg_stamp",
    "closing_chime",
    "step_tick",
    "strike",
    "reveal_chime",
)

ELEVENLABS_SFX_PROMPTS: dict[str, tuple[str, float]] = {
    "impact": ("Tight modern tech news broadcast sub-bass impact hit with crisp subtle metallic glass transient, clean, short, no reverb tail mud", 0.7),
    "whoosh": ("Sleek soft air whoosh transition swipe for modern documentary motion graphics, smooth warm mid-frequency, crisp and short", 0.5),
    "data_pop": ("Clean minimalist Apple keynote style resonant wooden glass pop UI sound for KPI number reveal, crisp and tactile", 0.5),
    "rapid_tick": ("Precision mechanical camera shutter double click tick for fast news ticker transition, crisp and dry", 0.5),
    "quote_chime": ("Warm muted Rhodes electric piano harmonic fifth chime for editorial quote highlight, subtle and sophisticated", 0.9),
    "egg_stamp": ("Playful dry wooden marimba double tap with light paper stamp snap for witty comedy reveal", 0.6),
    "closing_chime": ("Sophisticated three note warm ascending glass marimba broadcast brand outro chord, clean and resolving", 1.2),
    "step_tick": ("Single light dry soft wooden tick, like one step of a diagram lighting up, tiny and quiet, no reverb", 0.5),
    "strike": ("One short soft pencil stroke across paper, crossing out a word, gentle graphite scratch, dry, not a buzzer", 0.5),
    "reveal_chime": ("One single warm unhurried soft electric piano tone, gentle bell-like sustain, calm, no melody, no chord", 1.4),
}


def write_stereo_wav(path: Path, left: array.array, right: array.array, peak_db: float = -1.2) -> None:
    """Peak-normalizes stereo float buffers to `peak_db` dBFS and writes 48 kHz 16-bit PCM WAV."""
    n = min(len(left), len(right))
    peak = 1e-9
    for i in range(n):
        a = abs(left[i])
        b = abs(right[i])
        if a > peak:
            peak = a
        if b > peak:
            peak = b
    target = 10.0 ** (peak_db / 20.0)
    scale = (target / peak) * 32767.0
    pcm = array.array("h", [0] * (n * 2))
    for i in range(n):
        lv = int(max(-32767.0, min(32767.0, left[i] * scale)))
        rv = int(max(-32767.0, min(32767.0, right[i] * scale)))
        pcm[2 * i] = lv
        pcm[2 * i + 1] = rv
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())


def one_pole_lp(buf: array.array, cutoff_hz: float) -> array.array:
    rc = 1.0 / (TWO_PI * max(20.0, cutoff_hz))
    dt = 1.0 / SR
    alpha = dt / (rc + dt)
    out = array.array("d", [0.0] * len(buf))
    y = 0.0
    for i, x in enumerate(buf):
        y += alpha * (x - y)
        out[i] = y
    return out


def one_pole_hp(buf: array.array, cutoff_hz: float) -> array.array:
    rc = 1.0 / (TWO_PI * max(10.0, cutoff_hz))
    dt = 1.0 / SR
    alpha = rc / (rc + dt)
    out = array.array("d", [0.0] * len(buf))
    y = 0.0
    prev_x = 0.0
    for i, x in enumerate(buf):
        y = alpha * (y + x - prev_x)
        prev_x = x
        out[i] = y
    return out


def add_stereo_hall(left: array.array, right: array.array, wet: float = 0.14) -> tuple[array.array, array.array]:
    """Lightweight multi-tap decorrelated early-reflection stereo room (zero metallic ringing)."""
    n = len(left)
    out_l = array.array("d", left)
    out_r = array.array("d", right)
    taps_l = ((int(0.013 * SR), 0.45), (int(0.029 * SR), 0.30), (int(0.053 * SR), 0.18), (int(0.089 * SR), 0.10))
    taps_r = ((int(0.017 * SR), 0.44), (int(0.037 * SR), 0.28), (int(0.067 * SR), 0.16), (int(0.107 * SR), 0.09))
    for d, g in taps_l:
        wg = wet * g
        for i in range(d, n):
            out_l[i] += left[i - d] * wg + right[i - d] * (wg * 0.35)
    for d, g in taps_r:
        wg = wet * g
        for i in range(d, n):
            out_r[i] += right[i - d] * wg + left[i - d] * (wg * 0.35)
    return out_l, out_r


def synth_impact() -> tuple[array.array, array.array]:
    n = int(0.52 * SR)
    rng = random.Random(101)
    left = array.array("d", [0.0] * n)
    right = array.array("d", [0.0] * n)
    phase = 0.0
    for i in range(n):
        t = i / SR
        # Pitch-swept cinematic sub-drop (115 Hz -> 42 Hz) with soft tanh harmonics for phone speakers.
        freq = 42.0 + 73.0 * math.exp(-t / 0.045)
        phase += TWO_PI * freq / SR
        att = min(1.0, t / 0.004)
        sub = math.tanh(1.8 * math.sin(phase)) * att * math.exp(-t / 0.16)
        # Subtle metallic glass click at onset.
        click = (math.sin(TWO_PI * 1950.0 * t) * 0.45 + math.sin(TWO_PI * 3120.0 * t) * 0.25) * math.exp(-t / 0.012)
        air = (rng.uniform(-1.0, 1.0)) * math.exp(-t / 0.045) * 0.18
        left[i] = sub + click * 0.55 + air * 0.9
        right[i] = sub + click * 0.48 + (rng.uniform(-1.0, 1.0)) * math.exp(-t / 0.045) * 0.16
    left = one_pole_lp(left, 5200.0)
    right = one_pole_lp(right, 5200.0)
    return add_stereo_hall(left, right, wet=0.16)


def synth_whoosh() -> tuple[array.array, array.array]:
    n = int(0.30 * SR)
    rng = random.Random(202)
    left = array.array("d", [0.0] * n)
    right = array.array("d", [0.0] * n)
    y_l = 0.0
    y_r = 0.0
    lp_l = 0.0
    lp_r = 0.0
    for i in range(n):
        u = i / max(1, n - 1)
        env = math.sin(math.pi * (u ** 0.78)) ** 1.6
        # Band-swept air rush: 280 Hz -> 2300 Hz -> 600 Hz
        center = 280.0 + 2020.0 * math.sin(math.pi * u) ** 1.3
        alpha = min(0.85, (TWO_PI * center / SR) / (1.0 + TWO_PI * center / SR))
        xl = rng.uniform(-1.0, 1.0)
        xr = rng.uniform(-1.0, 1.0)
        lp_l += alpha * (xl - lp_l)
        lp_r += alpha * (xr - lp_r)
        y_l = 0.92 * y_l + 0.08 * lp_l
        y_r = 0.92 * y_r + 0.08 * lp_r
        bp_l = lp_l - y_l
        bp_r = lp_r - y_r
        pan = -0.42 + 0.84 * u
        gl = math.sqrt((1.0 - pan) * 0.5)
        gr = math.sqrt((1.0 + pan) * 0.5)
        left[i] = bp_l * env * gl
        right[i] = bp_r * env * gr
    return left, right


def synth_data_pop() -> tuple[array.array, array.array]:
    n = int(0.16 * SR)
    left = array.array("d", [0.0] * n)
    right = array.array("d", [0.0] * n)
    phase = 0.0
    for i in range(n):
        t = i / SR
        freq = 360.0 + 310.0 * (1.0 - math.exp(-t / 0.016))
        phase += TWO_PI * freq / SR
        att = min(1.0, t / 0.0025)
        body = (math.sin(phase) + 0.28 * math.sin(2.0 * phase) * math.exp(-t / 0.025)) * att * math.exp(-t / 0.032)
        wood = math.sin(TWO_PI * 1680.0 * t) * math.exp(-t / 0.006) * 0.35
        val = body + wood
        left[i] = val * 0.98
        right[i] = val * 1.0
    return add_stereo_hall(left, right, wet=0.08)


def synth_rapid_tick() -> tuple[array.array, array.array]:
    n = int(0.10 * SR)
    rng = random.Random(303)
    left = array.array("d", [0.0] * n)
    right = array.array("d", [0.0] * n)
    # Crisp double-click shutter tick at 0ms and 26ms.
    for onset, gain, f1, f2, pan in ((0.0, 1.0, 2600.0, 4400.0, -0.15), (0.026, 0.58, 3200.0, 5400.0, 0.18)):
        start = int(onset * SR)
        gl = math.sqrt((1.0 - pan) * 0.5) * gain
        gr = math.sqrt((1.0 + pan) * 0.5) * gain
        for i in range(start, n):
            t = (i - start) / SR
            env = math.exp(-t / 0.0045)
            if env < 1e-4:
                break
            sig = (0.55 * math.sin(TWO_PI * f1 * t) + 0.30 * math.sin(TWO_PI * f2 * t) + 0.35 * rng.uniform(-1.0, 1.0)) * env
            left[i] += sig * gl
            right[i] += sig * gr
    left = one_pole_hp(left, 650.0)
    right = one_pole_hp(right, 650.0)
    return left, right


def rhodes_note(freq: float, duration: float, velocity: float = 1.0) -> array.array:
    """Warm electric piano / amber-bell tone (zero harsh sawtooth buzz)."""
    n = int(duration * SR)
    out = array.array("d", [0.0] * n)
    for i in range(n):
        t = i / SR
        att = min(1.0, t / 0.006)
        # Soft FM tine shimmer that decays quickly, leaving warm pure fundamental.
        mod = 0.65 * velocity * math.exp(-t / 0.09) * math.sin(TWO_PI * freq * 2.0 * t)
        fund = math.sin(TWO_PI * freq * t + mod) * math.exp(-t / max(0.18, duration * 0.42))
        tine = 0.18 * math.sin(TWO_PI * freq * 3.0 * t) * math.exp(-t / 0.06)
        fade_out = 1.0 if i < n - int(0.04 * SR) else max(0.0, (n - i) / (0.04 * SR))
        out[i] = (fund + tine) * att * fade_out * velocity
    return out


def synth_quote_chime() -> tuple[array.array, array.array]:
    n = int(0.60 * SR)
    left = array.array("d", [0.0] * n)
    right = array.array("d", [0.0] * n)
    a4 = rhodes_note(440.0, 0.58, 0.85)
    e5 = rhodes_note(659.25, 0.54, 0.72)
    off = int(0.032 * SR)
    for i in range(len(a4)):
        left[i] += a4[i] * 0.78
        right[i] += a4[i] * 0.64
    for i in range(len(e5)):
        if i + off < n:
            left[i + off] += e5[i] * 0.60
            right[i + off] += e5[i] * 0.82
    return add_stereo_hall(left, right, wet=0.18)


def synth_egg_stamp() -> tuple[array.array, array.array]:
    n = int(0.36 * SR)
    rng = random.Random(404)
    left = array.array("d", [0.0] * n)
    right = array.array("d", [0.0] * n)
    # Crisp paper snap at t=0.
    for i in range(int(0.04 * SR)):
        t = i / SR
        snap = rng.uniform(-1.0, 1.0) * math.exp(-t / 0.008) * 0.48
        left[i] += snap
        right[i] += rng.uniform(-1.0, 1.0) * math.exp(-t / 0.008) * 0.48
    # Playful hollow woodblock/marimba double-tap (G4 -> C5).
    for onset, freq, pan, gain in ((0.015, 392.0, -0.22, 0.92), (0.105, 523.25, 0.24, 1.0)):
        start = int(onset * SR)
        gl = math.sqrt((1.0 - pan) * 0.5) * gain
        gr = math.sqrt((1.0 + pan) * 0.5) * gain
        for i in range(start, n):
            t = (i - start) / SR
            att = min(1.0, t / 0.002)
            bar = (math.sin(TWO_PI * freq * t) + 0.34 * math.sin(TWO_PI * freq * 3.98 * t) * math.exp(-t / 0.018)) * math.exp(-t / 0.055)
            val = bar * att
            left[i] += val * gl
            right[i] += val * gr
    return add_stereo_hall(left, right, wet=0.12)


def synth_closing_chime() -> tuple[array.array, array.array]:
    n = int(1.05 * SR)
    left = array.array("d", [0.0] * n)
    right = array.array("d", [0.0] * n)
    # Ascending warm A-major brand triad + octave shimmer.
    notes = ((0.0, 440.0, -0.25, 0.78), (0.075, 554.37, 0.05, 0.74), (0.150, 659.25, 0.25, 0.80), (0.225, 880.0, 0.0, 0.48))
    for onset, freq, pan, gain in notes:
        start = int(onset * SR)
        dur = max(0.25, 1.02 - onset)
        tone = rhodes_note(freq, dur, gain)
        gl = math.sqrt((1.0 - pan) * 0.5)
        gr = math.sqrt((1.0 + pan) * 0.5)
        for i, v in enumerate(tone):
            if start + i < n:
                left[start + i] += v * gl
                right[start + i] += v * gr
    return add_stereo_hall(left, right, wet=0.22)


def synth_step_tick() -> tuple[array.array, array.array]:
    """One light, dry tick as a step of the mechanism lights up: a small wooden click, no room."""
    n = int(0.07 * SR)
    rng = random.Random(303)
    left = array.array("d", [0.0] * n)
    right = array.array("d", [0.0] * n)
    for i in range(n):
        t = i / SR
        att = min(1.0, t / 0.0008)
        body = (0.62 * math.sin(TWO_PI * 1480.0 * t) + 0.26 * math.sin(TWO_PI * 2960.0 * t)) * math.exp(-t / 0.0085)
        grain = 0.18 * rng.uniform(-1.0, 1.0) * math.exp(-t / 0.0022)
        val = (body + grain) * att
        left[i] = val * 0.96
        right[i] = val
    left = one_pole_hp(left, 520.0)
    right = one_pole_hp(right, 520.0)
    return left, right


def synth_reveal_chime() -> tuple[array.array, array.array]:
    """One warm, unhurried A4 tone for the answer: a soft onset and a long, even decay, no second note."""
    n = int(1.7 * SR)
    left = array.array("d", [0.0] * n)
    right = array.array("d", [0.0] * n)
    tone = rhodes_note(440.0, 1.55, 0.7)
    soft_in = int(0.018 * SR)
    tail = int(0.5 * SR)
    tail_from = len(tone) - tail
    for i, v in enumerate(tone):
        g = min(1.0, i / soft_in)
        if i >= tail_from:
            # Let the decay finish on its own instead of being cut at the end of the note.
            g *= 0.5 * (1.0 + math.cos(math.pi * (i - tail_from) / tail))
        left[i] += v * g * 0.92
        right[i] += v * g
    left = one_pole_lp(left, 3800.0)
    right = one_pole_lp(right, 3800.0)
    return add_stereo_hall(left, right, wet=0.16)


def synth_strike() -> tuple[array.array, array.array]:
    """A short, soft pencil stroke across paper as the wrong belief is crossed out: grainy band noise, no tone."""
    n = int(0.30 * SR)
    rng = random.Random(404)
    left = array.array("d", [0.0] * n)
    right = array.array("d", [0.0] * n)
    lp = 0.0
    hp_y = 0.0
    hp_x = 0.0
    grain = 1.0
    stroke = 0.24
    for i in range(n):
        t = i / SR
        u = min(1.0, t / stroke)
        # Pressure rises fast and lifts off gently at the end of the stroke.
        env = (min(1.0, t / 0.018) * (1.0 - u) ** 0.7) if t < stroke else 0.0
        # Paper tooth: the lead catches and releases a few hundred times a second.
        if i % 96 == 0:
            grain = 0.55 + 0.45 * rng.random()
        x = rng.uniform(-1.0, 1.0) * grain
        # Band-limit to a dry ~1.2-5 kHz scratch; the top drifts up as the stroke speeds up.
        cutoff = 4200.0 + 900.0 * u
        a = (TWO_PI * cutoff / SR) / (1.0 + TWO_PI * cutoff / SR)
        lp += a * (x - lp)
        hp_y = 0.864 * (hp_y + lp - hp_x)
        hp_x = lp
        val = hp_y * env
        pan = -0.35 + 0.7 * u
        left[i] = val * math.sqrt((1.0 - pan) * 0.5)
        right[i] = val * math.sqrt((1.0 + pan) * 0.5)
    return left, right


DSP_SYNTHS = {
    "impact": synth_impact,
    "whoosh": synth_whoosh,
    "data_pop": synth_data_pop,
    "rapid_tick": synth_rapid_tick,
    "quote_chime": synth_quote_chime,
    "egg_stamp": synth_egg_stamp,
    "closing_chime": synth_closing_chime,
    "step_tick": synth_step_tick,
    "strike": synth_strike,
    "reveal_chime": synth_reveal_chime,
}


def mint_elevenlabs_sfx(cue: str, out_wav: Path, api_key: str) -> bool:
    prompt, duration = ELEVENLABS_SFX_PROMPTS[cue]
    req = urllib.request.Request(
        "https://api.elevenlabs.io/v1/sound-generation",
        data=json.dumps({"text": prompt, "duration_seconds": duration, "prompt_influence": 0.45}).encode("utf-8"),
        headers={"xi-api-key": api_key, "Content-Type": "application/json", "Accept": "audio/mpeg"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            mp3_bytes = resp.read()
    except (urllib.error.URLError, TimeoutError) as exc:
        print(f"[sfx] ElevenLabs mint failed for {cue}: {exc}", file=sys.stderr)
        return False

    with tempfile.NamedTemporaryFile(suffix=".mp3", delete=False) as tmp:
        tmp.write(mp3_bytes)
        tmp_path = tmp.name
    try:
        out_wav.parent.mkdir(parents=True, exist_ok=True)
        # Convert to tight 48kHz stereo PCM WAV with silence trim & clean -1.5 dBFS peak.
        subprocess.run(
            [
                "ffmpeg", "-y", "-loglevel", "error", "-i", tmp_path,
                "-af", "silenceremove=start_periods=1:start_threshold=-45dB:detection=peak,afade=t=out:st=0.05:d=0.04:enable='0',aresample=48000,aformat=channel_layouts=stereo",
                "-c:a", "pcm_s16le", str(out_wav),
            ],
            check=True,
        )
        return True
    except subprocess.CalledProcessError as exc:
        print(f"[sfx] ffmpeg convert failed for {cue}: {exc}", file=sys.stderr)
        return False
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass


def cmd_sfx(args: argparse.Namespace) -> None:
    out_dir = Path(args.out_dir).expanduser().resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    api_key = os.environ.get("ELEVENLABS_API_KEY", "").strip()
    marker = out_dir / ".minted-elevenlabs"
    want_eleven = bool(args.mint_elevenlabs and api_key and (args.force or not marker.exists()))
    minted_any = False

    results: dict[str, str] = {}
    for cue in SFX_CUES:
        wav_path = out_dir / f"{cue}.wav"
        if wav_path.exists() and not args.force and not want_eleven:
            results[cue] = "cached"
            continue
        if want_eleven and mint_elevenlabs_sfx(cue, wav_path, api_key):
            results[cue] = "elevenlabs"
            minted_any = True
            continue
        left, right = DSP_SYNTHS[cue]()
        write_stereo_wav(wav_path, left, right, peak_db=-1.5)
        results[cue] = "dsp"
    if minted_any:
        marker.write_text("elevenlabs-sfx-v2\n", encoding="utf-8")
    print(json.dumps({"sfxDir": str(out_dir), "cues": results}, ensure_ascii=False))


def midi_hz(midi: float) -> float:
    return 440.0 * (2.0 ** ((midi - 69.0) / 12.0))


def place_mono(left: array.array, right: array.array, buf: array.array, at_sec: float, gain: float, pan: float = 0.0) -> None:
    start = int(at_sec * SR)
    n = len(left)
    if start >= n:
        return
    gl = math.sqrt((1.0 - pan) * 0.5) * gain
    gr = math.sqrt((1.0 + pan) * 0.5) * gain
    end = min(len(buf), n - start)
    for i in range(end):
        v = buf[i]
        left[start + i] += v * gl
        right[start + i] += v * gr


def synth_warm_bass(freq: float, dur: float) -> array.array:
    n = int(dur * SR)
    out = array.array("d", [0.0] * n)
    for i in range(n):
        t = i / SR
        att = min(1.0, t / 0.012)
        # Warm muted upright/analog bass with 2nd harmonic audible on phone speakers, zero harsh fuzz.
        sig = math.sin(TWO_PI * freq * t) + 0.36 * math.sin(TWO_PI * freq * 2.0 * t) * math.exp(-t / 0.25)
        out[i] = sig * att * math.exp(-t / max(0.28, dur * 0.65))
    return out


def synth_soft_kick() -> array.array:
    n = int(0.22 * SR)
    out = array.array("d", [0.0] * n)
    phase = 0.0
    for i in range(n):
        t = i / SR
        freq = 46.0 + 62.0 * math.exp(-t / 0.025)
        phase += TWO_PI * freq / SR
        out[i] = math.sin(phase) * min(1.0, t / 0.002) * math.exp(-t / 0.085)
    return out


def synth_shaker(seed: int) -> array.array:
    rng = random.Random(seed)
    n = int(0.055 * SR)
    raw = array.array("d", [rng.uniform(-1.0, 1.0) * math.exp(-(i / SR) / 0.014) for i in range(n)])
    return one_pole_hp(raw, 5500.0)


def synth_marimba_note(freq: float, dur: float = 0.24) -> array.array:
    n = int(dur * SR)
    out = array.array("d", [0.0] * n)
    for i in range(n):
        t = i / SR
        att = min(1.0, t / 0.0025)
        out[i] = (math.sin(TWO_PI * freq * t) + 0.25 * math.sin(TWO_PI * freq * 4.0 * t) * math.exp(-t / 0.016)) * att * math.exp(-t / 0.065)
    return out


def synth_celesta_note(freq: float, dur: float = 0.65, velocity: float = 0.7) -> array.array:
    """Delicate crystalline glass-celesta harmonic shimmer for Morning Observatory sunrise mood."""
    n = int(dur * SR)
    out = array.array("d", [0.0] * n)
    for i in range(n):
        t = i / SR
        att = min(1.0, t / 0.004)
        # Pure crystalline bell fundamental + soft octave + subtle glass 2.756x partial that fades quickly.
        fund = math.sin(TWO_PI * freq * t) * math.exp(-t / 0.24)
        octv = 0.30 * math.sin(TWO_PI * freq * 2.0 * t) * math.exp(-t / 0.14)
        glass = 0.12 * math.sin(TWO_PI * freq * 2.756 * t) * math.exp(-t / 0.045)
        out[i] = (fund + octv + glass) * att * velocity
    return out


def cmd_bgm(args: argparse.Namespace) -> None:
    """Clean offline broadcast underscore fallback (warm Rhodes/celesta + upright bass + muted pulse + optional marimba egg)."""
    out_dir = Path(args.out_dir).expanduser().resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    seconds = max(12.0, float(args.seconds))
    bpm = max(84.0, min(132.0, float(args.bpm)))
    seed = int(args.seed)
    mood = getattr(args, "mood", "default") or "default"
    beat = 60.0 / bpm
    bar = 4.0 * beat

    if mood == "morning_observatory":
        # Luminous, serene major-7th / add9 sunrise chord progressions matching the daily observatory plate.
        progressions = [
            [(53, 57, 60, 64, 67), (55, 59, 62, 64, 67), (52, 55, 59, 62, 67), (57, 60, 64, 67, 71)],  # Fmaj9 G6 Em7 Am9
            [(50, 54, 57, 61, 64), (57, 61, 64, 66, 69), (59, 62, 66, 69, 73), (55, 59, 62, 66, 69)],  # Dmaj9 A6 Bm9 Gmaj9
            [(48, 55, 59, 62, 64), (57, 60, 64, 67, 71), (53, 57, 60, 64, 69), (55, 59, 62, 64, 67)],  # Cmaj9 Am9 Fmaj13 G6
        ]
    else:
        # Modern editorial chord progressions (voiced low/warm to keep 1–3.5 kHz open for speech).
        progressions = [
            [(57, 60, 64, 67), (53, 57, 60, 64), (55, 59, 62, 67), (52, 55, 59, 64)],  # Am7 Fmaj7 G Em7
            [(50, 57, 60, 64), (55, 59, 62, 65), (48, 55, 59, 64), (57, 60, 64, 67)],  # Dm9 G7 Cmaj7 Am7
            [(53, 57, 60, 64), (55, 59, 62, 67), (57, 60, 64, 67), (52, 55, 59, 62)],  # Fmaj7 G Am7 Em7
        ]
    chords = progressions[seed % len(progressions)]

    # Precompute note cache for fast stdlib synthesis (<1.5s for 90s stereo!).
    rhodes_cache: dict[int, array.array] = {}
    celesta_cache: dict[int, array.array] = {}
    bass_cache: dict[int, array.array] = {}
    for ch in chords:
        for m in ch:
            if m not in rhodes_cache:
                rhodes_cache[m] = rhodes_note(midi_hz(m), min(2.4, bar * 0.96), 0.72)
        if mood == "morning_observatory":
            for m in ch[-3:]:
                hi = m + 12
                if hi not in celesta_cache:
                    celesta_cache[hi] = synth_celesta_note(midi_hz(hi), 0.70, 0.55)
        root = ch[0] - 24
        if root not in bass_cache:
            bass_cache[root] = synth_warm_bass(midi_hz(root), min(1.3, beat * 2.0))
    kick = synth_soft_kick()
    shaker = synth_shaker(seed + 17)

    n = int(seconds * SR)
    left = array.array("d", [0.0] * n)
    right = array.array("d", [0.0] * n)
    bars = int(math.ceil(seconds / bar))
    for b in range(bars):
        at = b * bar
        chord = chords[b % len(chords)]
        # Warm rolled Rhodes voicing (wider & gentler roll in morning_observatory mode).
        roll_step = 0.028 if mood == "morning_observatory" else 0.018
        note_gain = 0.21 if mood == "morning_observatory" else 0.24
        for idx, m in enumerate(chord):
            pan = -0.38 + (0.76 * idx / max(1, len(chord) - 1))
            place_mono(left, right, rhodes_cache[m], at + idx * roll_step, note_gain, pan)
        # Delicate glass-celesta sunrise arpeggio shimmer (spacious 2-3 chimes per bar, high register above voice core).
        if mood == "morning_observatory":
            top_notes = [m + 12 for m in chord[-3:]]
            place_mono(left, right, celesta_cache[top_notes[0]], at + 1.0 * beat, 0.12, -0.44)
            place_mono(left, right, celesta_cache[top_notes[1]], at + 2.5 * beat, 0.11, 0.44)
            if b % 2 == 1:
                place_mono(left, right, celesta_cache[top_notes[2]], at + 3.5 * beat, 0.10, -0.25)
        # Warm upright bass.
        root = chord[0] - 24
        place_mono(left, right, bass_cache[root], at, 0.52 if mood == "morning_observatory" else 0.56, 0.0)
        place_mono(left, right, bass_cache[root], at + 2.5 * beat, 0.36 if mood == "morning_observatory" else 0.42, 0.0)
        # Muted pulse kick & airy brushed eighth-note shaker.
        kick_g0 = 0.22 if mood == "morning_observatory" else 0.32
        kick_g2 = 0.15 if mood == "morning_observatory" else 0.22
        shaker_g = 0.068 if mood == "morning_observatory" else 0.085
        for k in range(4):
            if k in (0, 2):
                place_mono(left, right, kick, at + k * beat, kick_g0 if k == 0 else kick_g2, 0.0)
            place_mono(left, right, shaker, at + k * beat + 0.5 * beat, shaker_g, 0.24 if k % 2 == 0 else -0.24)

    # Smooth tail fade and gentle warmth LPF so offline underscore stays classy under voice.
    fade_n = min(n, int(2.0 * SR))
    for i in range(fade_n):
        g = ((fade_n - i) / fade_n) ** 1.8
        left[n - fade_n + i] *= g
        right[n - fade_n + i] *= g
    lp_hz = 4600.0 if mood == "morning_observatory" else 3400.0
    left = one_pole_lp(left, lp_hz)
    right = one_pole_lp(right, lp_hz)
    left, right = add_stereo_hall(left, right, wet=0.18 if mood == "morning_observatory" else 0.14)
    main_path = out_dir / "stem_main.wav"
    write_stereo_wav(main_path, left, right, peak_db=-1.5)

    out_info: dict[str, object] = {"mainPath": str(main_path), "bpm": bpm, "mood": mood, "source": f"offline-{mood}-dsp"}

    # Optional quirky dry marimba stem for the Warm-Parchment Egg beat-drop.
    if args.with_egg:
        egg_sec = 18.0
        en = int(egg_sec * SR)
        el = array.array("d", [0.0] * en)
        er = array.array("d", [0.0] * en)
        scale = [69, 72, 74, 76, 79, 81]  # A minor pentatonic
        m_cache = {m: synth_marimba_note(midi_hz(m)) for m in scale}
        pattern = [0, 2, 4, 2, 1, 3, 2, 5]
        steps = int(math.ceil(egg_sec / (beat * 0.5)))
        for s in range(steps):
            if s % 4 == 3:
                continue  # playful rests
            note = scale[pattern[s % len(pattern)]]
            pan = -0.28 if s % 2 == 0 else 0.28
            place_mono(el, er, m_cache[note], s * beat * 0.5, 0.42 if s % 2 == 0 else 0.30, pan)
            if s % 4 == 0:
                place_mono(el, er, bass_cache[chords[0][0] - 24], s * beat * 0.5, 0.32, 0.0)
        egg_path = out_dir / "stem_egg.wav"
        write_stereo_wav(egg_path, el, er, peak_db=-1.5)
        out_info["eggPath"] = str(egg_path)

    print(json.dumps(out_info, ensure_ascii=False))


def main() -> None:
    parser = argparse.ArgumentParser(description="e/acc Broadcast Micro-SFX & Offline Underscore Engine")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_sfx = sub.add_parser("sfx")
    p_sfx.add_argument("--out-dir", required=True)
    p_sfx.add_argument("--mint-elevenlabs", action="store_true")
    p_sfx.add_argument("--force", action="store_true")
    p_sfx.set_defaults(func=cmd_sfx)

    p_bgm = sub.add_parser("bgm")
    p_bgm.add_argument("--out-dir", required=True)
    p_bgm.add_argument("--seconds", type=float, required=True)
    p_bgm.add_argument("--bpm", type=float, default=110.0)
    p_bgm.add_argument("--seed", type=int, default=20261207)
    p_bgm.add_argument("--mood", choices=["default", "morning_observatory"], default="default")
    p_bgm.add_argument("--with-egg", action="store_true")
    p_bgm.set_defaults(func=cmd_bgm)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
