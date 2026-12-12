#!/usr/bin/env python3
"""Unified Cloud GPU (Colab H100/G4/A100/L4 & SSH CUDA) Generative Media Worker for 视频号 「AI 早报」.

Executes all neural stages sequentially on one NVIDIA GPU with strict load -> run -> unload
(`torch.cuda.empty_cache()`) memory hygiene, SHA-256 content-addressed resume caching, and
JSONL progress streaming on stdout (all library chatter is routed to stderr).

All default models are 100% ungated Apache 2.0 / MIT on Hugging Face (zero HF_TOKEN required):
  1. Voice TTS      : FunAudioLLM/Fun-CosyVoice3-0.5B-2512 (clone + instruct) |
                      openbmb/VoxCPM2 (fixed controllable cloning: ref + (instruct), 48 kHz) |
                      Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice (zero-ref preset + instruct)
  2. Align & ASR QA : Qwen/Qwen3-ForcedAligner-0.6B + Qwen/Qwen3-ASR-1.7B (3-attempt escalating retake)
  3. Editorial Art  : black-forest-labs/FLUX.2-klein-4B (4-step multi-ref style lock) |
                      Tongyi-MAI/Z-Image-Turbo (8-step) | black-forest-labs/FLUX.1-schnell (fallback)
  4. Cinematic I2V  : Wan-AI/Wan2.2-I2V-A14B-Diffusers + lightx2v/Wan2.2-Lightning 4-step LoRA (>=70 GB) |
                      diffusers/LTX-2.3-Distilled-Diffusers / Lightricks/LTX-Video (20-69 GB)
  5. Broadcast BGM  : ACE-Music/Ace-Step1.5 (MIT, 48 kHz stereo key/BPM-locked stems)

Usage:
  python3 colab-media-worker.py --manifest job_manifest.json --out-dir ./out [--cache-dir /content/eacc-cache] [--archive-out outputs.tar.gz]
"""
from __future__ import annotations

import argparse
import gc
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tarfile
import time
from pathlib import Path
from typing import Any

# Preserve real stdout strictly for JSONL protocol lines; redirect stray prints/tqdm to stderr.
PROTOCOL_OUT = sys.stdout
sys.stdout = sys.stderr

EMOTION_TEMPO_MULT: dict[str, float] = {
    "hook_punch": 1.04,
    "authoritative": 1.01,
    "analytical": 0.99,
    "urgent_brisk": 1.06,
    "conversational": 1.01,
    "deadpan_wry": 0.97,
    "sober_factual": 0.96,
    "warm_cta": 1.00,
}

DEFAULT_EMOTION_INSTRUCTS: dict[str, str] = {
    "hook_punch": "语速偏快，干脆利落，开头带点悬念和反差感，像懂行的科技博主抛猛料",
    "authoritative": "自信沉稳的年轻科技主理人，吐字清晰有力量，自然聊天感，不要播音腔",
    "analytical": "冷静透彻的分析语气，节奏从容，在关键转折词上自然加重，像老友拆解行业内幕",
    "urgent_brisk": "语速轻快紧凑，干脆利落，信息密度高但吐字清晰不吞音",
    "conversational": "轻松自然的科技播客口吻，带一点理性乐观的锐度，完全口语化",
    "deadpan_wry": "一本正经带点冷幽默的反差感，停顿利落，不夸张大笑，像面无表情抖包袱",
    "sober_factual": "克制平稳的客观叙述，语速放缓，严肃认真，不带戏谑或情绪渲染",
    "warm_cta": "温暖有互动感的收尾，像抛给听众一个好问题，节奏明快自然",
}

THEME_ART_STYLES: dict[str, str] = {
    "amber": (
        "Minimalist luxury editorial 3D still life and architectural light study on deep warm obsidian background (#0C0907), "
        "luminous molten amber (#FF6A1A) and brushed champagne gold (#FFD9A0) rim lighting, translucent smoked glass and matte anodized titanium textures, "
        "single bold iconic visual metaphor instantly legible at small mobile thumbnail size, generous dark negative space at top and bottom margins for typography, "
        "Bloomberg Quicktake meets Apple Keynote industrial craft."
    ),
    "ink": (
        "Minimalist luxury editorial 3D still life on deep charcoal obsidian ground (#111316), "
        "crisp silver-white specular rim lighting and subtle platinum metallic accents, frosted architectural glass and matte graphite forms, "
        "single bold iconic visual metaphor, generous dark negative space at top and bottom margins, Swiss editorial broadcast aesthetic."
    ),
    "blue": (
        "Minimalist luxury editorial 3D still life on deep midnight navy obsidian ground (#0B1320), "
        "luminous cobalt-ice (#6EA8FF) and pale sapphire rim lighting, precision optical glass and dark anodized aluminum geometry, "
        "single bold iconic visual metaphor, generous dark negative space at top and bottom margins, modern science editorial craft."
    ),
}

EGG_ART_STYLE = (
    "Tactile modern Risograph and editorial ink print illustration on warm cream newsprint paper (#F4ECDC), "
    "rich dark sepia ink (#2A1F16) with punchy vermilion red (#A3321C) spot color, subtle paper grain, clever understated satirical visual metaphor, "
    "clean minimalist composition inspired by The New Yorker spot illustrations."
)

ZERO_TEXT_SUFFIX = (
    "Purely non-verbal visual symbolism, blank unlabelled surfaces, completely free of text, letters, numbers, words, "
    "typography, watermarks, UI screens, charts, brand logos, or recognizable human faces."
)


def emit(event: dict[str, Any]) -> None:
    print(json.dumps(event, ensure_ascii=False), file=PROTOCOL_OUT, flush=True)


def cleanup_cuda() -> None:
    gc.collect()
    try:
        import torch
        if torch.cuda.is_available():
            torch.cuda.synchronize()
            torch.cuda.empty_cache()
            torch.cuda.ipc_collect()
    except Exception:
        pass


def detect_gpu_profile() -> dict[str, Any]:
    try:
        import torch
        if not torch.cuda.is_available():
            return {"name": None, "vramGb": 0.0, "bf16": False, "tier": "CPU"}
        props = torch.cuda.get_device_properties(0)
        vram_gb = round(props.total_memory / (1024 ** 3), 1)
        bf16 = bool(torch.cuda.is_bf16_supported())
        if vram_gb >= 70:
            tier = "HIGH_80"
        elif vram_gb >= 35:
            tier = "MID_40"
        elif vram_gb >= 20:
            tier = "L4_24"
        else:
            tier = "LOW_16"
        return {"name": props.name, "vramGb": vram_gb, "bf16": bf16, "tier": tier}
    except Exception as exc:
        return {"name": None, "vramGb": 0.0, "bf16": False, "tier": "CPU", "error": str(exc)}


# ── Audio Processing & Verification Helpers ──────────────────────────────────

def resample_and_trim_voice(audio: Any, sr: int, target_sr: int = 48000) -> tuple[Any, float, dict[str, float]]:
    """Resamples mono float audio to 48 kHz, trims dead silence keeping 35ms head / 55ms tail breath, returns QA stats."""
    import numpy as np

    wav = np.asarray(audio, dtype=np.float32)
    if wav.ndim > 1:
        wav = wav.mean(axis=-1)
    if sr != target_sr and wav.size > 0:
        try:
            from scipy.signal import resample_poly
            g = math.gcd(sr, target_sr)
            wav = resample_poly(wav, target_sr // g, sr // g).astype(np.float32)
        except Exception:
            x_old = np.linspace(0.0, 1.0, wav.size, endpoint=False)
            n_new = int(round(wav.size * target_sr / sr))
            x_new = np.linspace(0.0, 1.0, n_new, endpoint=False)
            wav = np.interp(x_new, x_old, wav).astype(np.float32)

    if wav.size == 0:
        return wav, 0.0, {"rmsDb": -100.0, "peakDb": -100.0}

    # Remove DC offset.
    wav = wav - float(np.mean(wav))

    # Breath-preserving silence trim (threshold -45 dBFS, keep 35ms head & 55ms tail).
    thresh = 10.0 ** (-45.0 / 20.0)
    win = max(1, int(0.010 * target_sr))
    abs_w = np.abs(wav)
    active = np.flatnonzero(abs_w > thresh)
    if active.size > 0:
        start = max(0, int(active[0]) - int(0.035 * target_sr))
        end = min(wav.size, int(active[-1]) + int(0.055 * target_sr))
        wav = wav[start:end]

    # Gentle 8ms fade in/out to guarantee zero clicks at splice boundaries.
    fade = min(wav.size // 4, int(0.008 * target_sr))
    if fade > 4:
        ramp = np.linspace(0.0, 1.0, fade, dtype=np.float32)
        wav[:fade] *= ramp
        wav[-fade:] *= ramp[::-1]

    peak = float(np.max(np.abs(wav))) + 1e-9
    rms = float(np.sqrt(np.mean(wav * wav))) + 1e-9
    # Guard against clipping while keeping dynamic range natural.
    if peak > 0.89:
        wav = wav * (0.85 / peak)
        peak = 0.85
        rms = float(np.sqrt(np.mean(wav * wav))) + 1e-9

    stats = {"rmsDb": round(20.0 * math.log10(rms), 2), "peakDb": round(20.0 * math.log10(peak), 2)}
    return wav, float(wav.size) / float(target_sr), stats


def _flat_ascii(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", s.lower())


def apply_tempo_wav(wav_path: Path, tempo: float) -> float:
    """Applies pitch-preserving speed adjustment via ffmpeg rubberband (fallback atempo) before Forced Alignment."""
    import soundfile as sf

    if abs(tempo - 1.0) < 0.01:
        info = sf.info(str(wav_path))
        return float(info.duration)
    clamped = max(0.75, min(1.35, tempo))
    tmp = wav_path.with_suffix(".tempo.wav")
    for flt in (f"rubberband=tempo={clamped:.3f}", f"atempo={clamped:.3f}"):
        proc = subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error", "-i", str(wav_path), "-af", flt, "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le", str(tmp)],
            capture_output=True,
        )
        if proc.returncode == 0 and tmp.exists() and tmp.stat().st_size > 1024:
            shutil.move(str(tmp), str(wav_path))
            break
    if tmp.exists():
        tmp.unlink()
    return float(sf.info(str(wav_path)).duration)


def measure_median_f0(wav_path: str | Path) -> float | None:
    """Computes voiced median fundamental frequency (F0, Hz) via librosa.yin (fallback autocorrelation) for speaker identity QA."""
    try:
        import numpy as np
        import soundfile as sf

        y, sr = sf.read(str(wav_path), dtype="float32")
        if y.ndim > 1:
            y = y.mean(axis=-1)
        if y.size < int(0.25 * sr):
            return None
        try:
            import librosa

            # Downsample to 16 kHz for fast, accurate YIN pitch tracking (~30ms per beat).
            if sr != 16000:
                y16 = librosa.resample(y, orig_sr=sr, target_sr=16000)
                sr_use = 16000
            else:
                y16 = y
                sr_use = sr
            rms = librosa.feature.rms(y=y16, frame_length=1024, hop_length=256)[0]
            f0 = librosa.yin(y16, fmin=55.0, fmax=420.0, sr=sr_use, frame_length=1024, hop_length=256)
            n = min(len(rms), len(f0))
            rms, f0 = rms[:n], f0[:n]
            thr = float(np.percentile(rms, 35))
            voiced = f0[(rms > max(thr, 0.015)) & (f0 > 60.0) & (f0 < 400.0)]
            if voiced.size < 5:
                return None
            return round(float(np.median(voiced)), 1)
        except Exception:
            return None
    except Exception:
        return None


def verify_beat_qa(
    display_text: str,
    spoken_text: str,
    heard: str,
    duration_sec: float,
    audio_stats: dict[str, float],
    hints: list[dict[str, str]],
    lexicon: dict[str, Any],
    beat_f0_hz: float | None = None,
    ref_f0_hz: float | None = None,
) -> dict[str, Any]:
    """Mirrors scripts/wechat-video-phonetics.ts canonical ASR + audio sanity QA checks."""
    heard_flat = _flat_ascii(heard)
    heard_norm = re.sub(r"\s+", "", heard.lower())
    terms: dict[str, Any] = lexicon.get("terms", {})
    storage_units: dict[str, str] = lexicon.get("storageUnits", {})

    alias_map: dict[str, set[str]] = {}
    for term, entry in terms.items():
        k = _flat_ascii(term)
        alts = {k, _flat_ascii(entry.get("spoken", ""))}
        if entry.get("fallbackSpoken"):
            alts.add(_flat_ascii(entry["fallbackSpoken"]))
        for a in entry.get("asrAliases", []):
            alts.add(re.sub(r"\s+", "", a.lower()))
        alias_map[k] = {x for x in alts if x}
    for h in hints:
        k = _flat_ascii(h.get("display", ""))
        if not k:
            continue
        s = alias_map.setdefault(k, {k})
        s.add(_flat_ascii(h.get("spoken", "")))
        s.add(re.sub(r"\s+", "", h.get("spoken", "").lower()))

    entities = re.findall(r"[A-Za-z][A-Za-z0-9./+'-]*[A-Za-z0-9]|[0-9]+(?:\.[0-9]+)?(?:PB|TB|GB|MB|KB)\b", display_text, flags=re.I)
    missing: list[str] = []
    for ent in entities:
        k = _flat_ascii(ent)
        if len(k) <= 1:
            continue
        cands = set(alias_map.get(k, {k}))
        m = re.match(r"^(\d+(?:\.\d+)?)(PB|TB|GB|MB|KB)$", ent, flags=re.I)
        if m:
            num, unit = m.group(1), m.group(2).upper()
            zh_u = storage_units.get(unit, unit).lower()
            cands.update({f"{num}{unit.lower()}", f"{num}{zh_u}"})
        ok = any((c in heard_flat if re.fullmatch(r"[a-z0-9]+", c) else c in heard_norm) for c in cands if c)
        if not ok:
            missing.append(ent)

    def _han(s: str) -> list[str]:
        s2 = re.sub(r"[零一二三四五六七八九十百千万亿点正负百分之]", "", s)
        return [ch for ch in s2 if "\u4e00" <= ch <= "\u9fff"]

    a_han, b_han = _han(display_text), _han(heard)
    dp = [0] * (len(b_han) + 1)
    for ca in a_han:
        diag = 0
        for j in range(1, len(b_han) + 1):
            above = dp[j]
            dp[j] = diag + 1 if ca == b_han[j - 1] else max(dp[j], dp[j - 1])
            diag = above
    hanzi_recall = (dp[-1] / len(a_han)) if a_han else 1.0

    # Speaking rate sanity (prevents runaway loops or clipped ends).
    spoken_units = len([c for c in spoken_text if "\u4e00" <= c <= "\u9fff"]) + len(re.findall(r"[A-Za-z0-9]+", spoken_text))
    cps = (spoken_units / duration_sec) if duration_sec > 0.1 else 99.0

    problems: list[str] = [f"没听出「{m}」" for m in missing]
    if hanzi_recall < 0.92:
        problems.append(f"汉字只对上 {round(hanzi_recall * 100)}%")
    if duration_sec < 0.6 or cps < 2.2 or cps > 8.2:
        problems.append(f"语速异常 ({cps:.1f} 词/秒, {duration_sec:.1f}s)")
    if audio_stats.get("rmsDb", -20.0) < -34.0:
        problems.append(f"音量过低 ({audio_stats['rmsDb']} dBFS)")

    f0_dev_pct: float | None = None
    if beat_f0_hz and ref_f0_hz and ref_f0_hz > 40.0:
        f0_dev_pct = round(abs(beat_f0_hz - ref_f0_hz) / ref_f0_hz * 100.0, 1)
        if f0_dev_pct > 25.0:
            problems.append(f"音色基频偏移 {f0_dev_pct:.1f}% ({beat_f0_hz}Hz vs 参考 {ref_f0_hz}Hz)")

    error_score = (
        len(missing) * 10.0
        + max(0.0, 0.92 - hanzi_recall) * 100.0
        + (15.0 if (cps < 2.2 or cps > 8.2) else 0.0)
        + (10.0 if audio_stats.get("rmsDb", -20.0) < -34.0 else 0.0)
        + ((f0_dev_pct - 20.0) * 1.5 if (f0_dev_pct is not None and f0_dev_pct > 25.0) else 0.0)
    )
    return {
        "ok": len(problems) == 0,
        "missingEntities": missing,
        "hanziRecall": round(hanzi_recall, 4),
        "cps": round(cps, 2),
        "beatF0Hz": beat_f0_hz,
        "refF0Hz": ref_f0_hz,
        "f0DeviationPct": f0_dev_pct,
        "problems": problems,
        "errorScore": round(error_score, 3),
    }


def expand_missing_tokens(spoken_text: str, missing: list[str], lexicon: dict[str, Any]) -> str:
    terms: dict[str, Any] = lexicon.get("terms", {})
    out = spoken_text
    for ent in missing:
        repl = None
        for k, v in terms.items():
            if k.lower() == ent.lower():
                repl = v.get("fallbackSpoken") or v.get("spoken")
                break
        if not repl:
            repl = " ".join(ent) if re.fullmatch(r"[A-Z]{2,6}", ent) else re.sub(r"([a-z])([A-Z])", r"\1 \2", ent)
        if repl and repl != ent:
            out = re.sub(re.escape(ent), repl, out, flags=re.I)
    return re.sub(r" {2,}", " ", out).strip()


# ── Stage 1: Voice TTS Engines ───────────────────────────────────────────────

class TtsRunner:
    def __init__(self, engine: str, ref_audio: str | None, ref_text: str | None, gpu: dict[str, Any]):
        self.requested = engine
        self.engine = engine
        if ref_audio:
            p = Path(ref_audio)
            if not p.exists():
                raise FileNotFoundError(f"Configured refAudio not found on GPU host: {ref_audio}")
            self.ref_audio: str | None = str(p.resolve())
        else:
            self.ref_audio = None
        self.ref_text = ref_text.strip() if isinstance(ref_text, str) and ref_text.strip() else None
        self.gpu = gpu
        self.model: Any = None
        self.sample_rate = 24000
        self._load()

    def _load(self) -> None:
        order = (
            (["cosyvoice3", "voxcpm2-ctrl", "qwen3-tts"] if self.ref_audio else ["qwen3-tts", "voxcpm2-ctrl", "cosyvoice3"])
            if self.requested == "auto"
            else [self.requested, "voxcpm2-ctrl", "qwen3-tts"]
        )
        errors: list[str] = []
        for candidate in order:
            try:
                if candidate == "cosyvoice3":
                    self._load_cosyvoice3()
                elif candidate == "voxcpm2-ctrl":
                    self._load_voxcpm2()
                elif candidate == "qwen3-tts":
                    self._load_qwen3_tts()
                else:
                    continue
                self.engine = candidate
                emit({"stage": "tts_loaded", "engine": self.engine, "sampleRate": self.sample_rate, "hasRef": bool(self.ref_audio)})
                return
            except Exception as exc:
                errors.append(f"{candidate}: {exc}")
                print(f"[tts] Failed loading {candidate}: {exc}", file=sys.stderr)
        raise RuntimeError("No GPU TTS engine could be loaded: " + " | ".join(errors))

    def _load_cosyvoice3(self) -> None:
        from huggingface_hub import snapshot_download
        from cosyvoice.cli.cosyvoice import AutoModel

        model_dir = snapshot_download("FunAudioLLM/Fun-CosyVoice3-0.5B-2512")
        self.model = AutoModel(model_dir=model_dir)
        self.sample_rate = int(getattr(self.model, "sample_rate", 24000))

    def _load_voxcpm2(self) -> None:
        from voxcpm import VoxCPM

        offline = os.environ.get("HF_HUB_OFFLINE") == "1"
        self.model = VoxCPM.from_pretrained("openbmb/VoxCPM2", load_denoiser=False, local_files_only=offline)
        self.sample_rate = int(getattr(getattr(self.model, "tts_model", None), "sample_rate", 48000))

    def _load_qwen3_tts(self) -> None:
        import torch
        from huggingface_hub import snapshot_download
        from qwen_tts import Qwen3TTSModel

        dtype = torch.bfloat16 if self.gpu["bf16"] else torch.float16
        repo = "Qwen/Qwen3-TTS-12Hz-1.7B-Base" if self.ref_audio else "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice"
        model_id = snapshot_download(repo, local_files_only=True) if os.environ.get("HF_HUB_OFFLINE") == "1" else repo
        kwargs: dict[str, Any] = {"device_map": "cuda:0", "dtype": dtype}
        try:
            import flash_attn  # noqa: F401
            kwargs["attn_implementation"] = "flash_attention_2"
        except Exception:
            pass
        self.model = Qwen3TTSModel.from_pretrained(model_id, **kwargs)
        self.sample_rate = 24000

    def synthesize(self, text: str, instruct: str, seed: int, pace: str = "medium") -> tuple[Any, int]:
        import numpy as np
        import torch

        torch.manual_seed(seed)
        if torch.cuda.is_available():
            torch.cuda.manual_seed_all(seed)

        if self.engine == "cosyvoice3":
            if self.ref_audio:
                prompt = f"You are a helpful assistant. {instruct}<|endofprompt|>"
                chunks = [
                    r["tts_speech"].detach().cpu().numpy().squeeze()
                    for r in self.model.inference_instruct2(text, prompt, self.ref_audio, stream=False)
                ]
            else:
                chunks = [
                    r["tts_speech"].detach().cpu().numpy().squeeze()
                    for r in self.model.inference_sft(text, "中文男", stream=False)
                ]
            return np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.float32), self.sample_rate

        if self.engine == "voxcpm2-ctrl":
            # STRICT SPEAKER IDENTITY LOCK for VoxCPM2:
            # Never prepend `(instruct)` when `ref_audio` is provided — VoxCPM2's parenthesized style prefix
            # enters VoiceDesign mode and can randomize speaker timbre/gender per beat!
            # Instead: use ultimate cloning (`reference_wav_path` + `prompt_wav_path` + `prompt_text`) when
            # ref_text is provided, else pure `reference_wav_path`, and apply crisp per-beat pacing via
            # pitch-preserving rubberband tempo modulation.
            kwargs: dict[str, Any] = {
                "inference_timesteps": int(os.environ.get("VOXCPM_TIMESTEPS") or 16),
                "cfg_value": 2.0,
                "normalize": False,
                "denoise": False,
                "retry_badcase": True,
            }
            if self.ref_audio:
                kwargs["reference_wav_path"] = self.ref_audio
                if self.ref_text:
                    kwargs["prompt_wav_path"] = self.ref_audio
                    kwargs["prompt_text"] = self.ref_text
                prompt_text = text
            else:
                # Zero-ref VoiceDesign mode: anchor explicit consistent male tech-host voice so gender never drifts.
                anchored = f"沉稳清晰的年轻科技男主理人，{instruct}" if instruct else "沉稳清晰的年轻科技男主理人"
                prompt_text = f"({anchored}){text}"
            wav = self.model.generate(text=prompt_text, **kwargs)
            return np.asarray(wav, dtype=np.float32), self.sample_rate

        if self.engine == "qwen3-tts":
            if self.ref_audio and hasattr(self.model, "generate_voice_clone"):
                wavs, sr = self.model.generate_voice_clone(
                    text=text, language="Chinese", ref_audio=self.ref_audio, ref_text=self.ref_text or ""
                )
            else:
                wavs, sr = self.model.generate_custom_voice(
                    text=text, language="Chinese", speaker="Uncle_Fu", instruct=instruct
                )
            self.sample_rate = int(sr)
            return np.asarray(wavs[0], dtype=np.float32), int(sr)

        raise RuntimeError(f"Unsupported TTS engine: {self.engine}")

    def unload(self) -> None:
        self.model = None
        cleanup_cuda()


# ── Stage 2: Forced Alignment + ASR ──────────────────────────────────────────

class ListenRunner:
    """Runs Qwen3-ForcedAligner + Qwen3-ASR; splits into two sequential loads on <14 GB GPUs (e.g., 8 GB RTX 4070)."""

    def __init__(self, gpu: dict[str, Any]):
        import torch
        from huggingface_hub import snapshot_download

        self.gpu = gpu
        self.dtype = torch.bfloat16 if gpu["bf16"] else torch.float16
        self.sequential = gpu["vramGb"] < 14.0
        offline = os.environ.get("HF_HUB_OFFLINE") == "1"
        self.aligner_id = snapshot_download("Qwen/Qwen3-ForcedAligner-0.6B", local_files_only=True) if offline else "Qwen/Qwen3-ForcedAligner-0.6B"
        self.asr_id = snapshot_download("Qwen/Qwen3-ASR-1.7B", local_files_only=True) if offline else "Qwen/Qwen3-ASR-1.7B"
        self.aligner: Any = None
        self.asr: Any = None
        if not self.sequential:
            from qwen_asr import Qwen3ASRModel, Qwen3ForcedAligner
            self.aligner = Qwen3ForcedAligner.from_pretrained(self.aligner_id, dtype=self.dtype, device_map="cuda:0")
            self.asr = Qwen3ASRModel.from_pretrained(self.asr_id, dtype=self.dtype, device_map="cuda:0")
        emit({"stage": "listen_loaded", "aligner": "Qwen3-ForcedAligner-0.6B", "asr": "Qwen3-ASR-1.7B", "sequential": self.sequential})

    def batch_align_and_transcribe(self, items: list[tuple[str, str, str]]) -> dict[str, tuple[list[list[Any]], str]]:
        from qwen_asr import Qwen3ASRModel, Qwen3ForcedAligner

        words_map: dict[str, list[list[Any]]] = {}
        heard_map: dict[str, str] = {}
        if not self.sequential:
            for bid, wav_path, spoken_text in items:
                aligned = self.aligner.align(audio=wav_path, text=spoken_text, language="Chinese")[0]
                words_map[bid] = [[w.text, round(float(w.start_time), 3), round(float(w.end_time), 3)] for w in aligned]
                heard_map[bid] = str(self.asr.transcribe(audio=wav_path, language="Chinese")[0].text)
            return {bid: (words_map[bid], heard_map[bid]) for bid, _, _ in items}

        # Strict sequential mode for 8–12 GB GPUs (aligner ~1.8 GB -> unload -> ASR ~4.4 GB -> unload).
        aligner = Qwen3ForcedAligner.from_pretrained(self.aligner_id, dtype=self.dtype, device_map="cuda:0")
        try:
            for bid, wav_path, spoken_text in items:
                aligned = aligner.align(audio=wav_path, text=spoken_text, language="Chinese")[0]
                words_map[bid] = [[w.text, round(float(w.start_time), 3), round(float(w.end_time), 3)] for w in aligned]
        finally:
            del aligner
            cleanup_cuda()

        asr = Qwen3ASRModel.from_pretrained(self.asr_id, dtype=self.dtype, device_map="cuda:0")
        try:
            for bid, wav_path, _ in items:
                heard_map[bid] = str(asr.transcribe(audio=wav_path, language="Chinese")[0].text)
        finally:
            del asr
            cleanup_cuda()

        return {bid: (words_map[bid], heard_map[bid]) for bid, _, _ in items}

    def unload(self) -> None:
        self.aligner = None
        self.asr = None
        cleanup_cuda()


# ── Stage 3: Editorial Key Art (100% Ungated Apache 2.0) ─────────────────────

def build_art_prompt(raw_prompt: str, theme: str, beat_type: str) -> str:
    style = EGG_ART_STYLE if beat_type == "egg_punchline" else THEME_ART_STYLES.get(theme, THEME_ART_STYLES["amber"])
    return f"{style} Subject: {raw_prompt.strip()}. {ZERO_TEXT_SUFFIX}"


def run_editorial_art_stage(
    tasks: list[dict[str, Any]],
    theme: str,
    style_anchor: str | None,
    out_dir: Path,
    cache_dir: Path,
    gpu: dict[str, Any],
) -> dict[str, dict[str, Any]]:
    results: dict[str, dict[str, Any]] = {}
    pending: list[dict[str, Any]] = []
    for task in tasks:
        cid = task["id"]
        ckey = task["cacheKey"]
        cached = cache_dir / f"art_{ckey}.jpg"
        dest = out_dir / "art" / f"{cid}.jpg"
        dest.parent.mkdir(parents=True, exist_ok=True)
        if cached.exists() and cached.stat().st_size > 2048:
            shutil.copy2(cached, dest)
            results[cid] = {"src": f"art/{cid}.jpg", "width": task["width"], "height": task["height"], "cached": True}
            emit({"stage": "art", "id": cid, "cached": True})
        else:
            pending.append(task)

    if not pending:
        return results
    if gpu["vramGb"] < 12.0:
        emit({"stage": "art_skipped", "reason": f"vram_{gpu['vramGb']}gb_below_12gb_minimum"})
        return results

    import torch
    from PIL import Image

    dtype = torch.bfloat16 if gpu["bf16"] else torch.float16
    pipe = None
    engine_used = None
    anchor_img = Image.open(style_anchor).convert("RGB") if (style_anchor and Path(style_anchor).exists()) else None

    # Try ungated SOTA pipelines in priority order: FLUX.2-klein-4B -> Z-Image-Turbo -> FLUX.1-schnell
    for name in ("flux2-klein", "z-image-turbo", "flux1-schnell"):
        try:
            if name == "flux2-klein":
                from diffusers import Flux2KleinPipeline
                pipe = Flux2KleinPipeline.from_pretrained("black-forest-labs/FLUX.2-klein-4B", torch_dtype=dtype)
            elif name == "z-image-turbo":
                from diffusers import ZImagePipeline
                pipe = ZImagePipeline.from_pretrained("Tongyi-MAI/Z-Image-Turbo", torch_dtype=dtype)
            else:
                from diffusers import FluxPipeline
                pipe = FluxPipeline.from_pretrained("black-forest-labs/FLUX.1-schnell", torch_dtype=dtype)
            if gpu["tier"] in ("L4_24", "LOW_16"):
                pipe.enable_model_cpu_offload()
            else:
                pipe.to("cuda")
            engine_used = name
            emit({"stage": "art_loaded", "engine": engine_used})
            break
        except Exception as exc:
            print(f"[art] Could not load {name}: {exc}", file=sys.stderr)

    if pipe is None or engine_used is None:
        emit({"stage": "art_skipped", "reason": "no_diffusers_image_pipeline_available"})
        return results

    try:
        for task in pending:
            cid = task["id"]
            ckey = task["cacheKey"]
            w, h = int(task["width"]), int(task["height"])
            prompt = build_art_prompt(task["prompt"], theme, task.get("beatType", "hero_visual"))
            gen = torch.Generator(device="cuda" if gpu["tier"] not in ("L4_24", "LOW_16") else "cpu").manual_seed(int(task["seed"]))
            t0 = time.time()
            if engine_used == "flux2-klein":
                call_kwargs: dict[str, Any] = {"prompt": prompt, "width": w, "height": h, "num_inference_steps": 4, "guidance_scale": 1.0, "generator": gen}
                if anchor_img is not None and task.get("beatType") != "egg_punchline":
                    call_kwargs["image"] = anchor_img
                img = pipe(**call_kwargs).images[0]
            elif engine_used == "z-image-turbo":
                img = pipe(prompt=prompt, width=w, height=h, num_inference_steps=8, guidance_scale=0.0, generator=gen).images[0]
            else:
                img = pipe(prompt=prompt, width=w, height=h, num_inference_steps=4, guidance_scale=0.0, generator=gen).images[0]

            dest = out_dir / "art" / f"{cid}.jpg"
            cached = cache_dir / f"art_{ckey}.jpg"
            img.convert("RGB").save(cached, format="JPEG", quality=94, optimize=True)
            shutil.copy2(cached, dest)
            elapsed = round(time.time() - t0, 2)
            results[cid] = {"src": f"art/{cid}.jpg", "width": w, "height": h, "engine": engine_used, "seconds": elapsed, "cached": False}
            emit({"stage": "art", "id": cid, "engine": engine_used, "seconds": elapsed})
    finally:
        del pipe
        cleanup_cuda()

    return results


# ── Stage 4: Cinematic I2V B-Roll (Always Image-to-Video, Max 2 Beats) ───────

def encode_frames_mp4(frames: list[Any], out_mp4: Path, fps: int = 24) -> None:
    """Encodes PIL/numpy video frames into compact muted H.264 yuv420p MP4."""
    import tempfile
    from PIL import Image

    out_mp4.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        for i, fr in enumerate(frames):
            img = fr if isinstance(fr, Image.Image) else Image.fromarray(fr)
            img.convert("RGB").save(Path(tmp) / f"{i:04d}.png")
        subprocess.run(
            [
                "ffmpeg", "-y", "-loglevel", "error",
                "-framerate", str(fps), "-i", f"{tmp}/%04d.png",
                "-c:v", "libx264", "-preset", "medium", "-crf", "16",
                "-pix_fmt", "yuv420p", "-an", "-movflags", "+faststart",
                str(out_mp4),
            ],
            check=True,
        )


def run_broll_stage(
    tasks: list[dict[str, Any]],
    art_results: dict[str, dict[str, Any]],
    out_dir: Path,
    cache_dir: Path,
    gpu: dict[str, Any],
) -> dict[str, dict[str, Any]]:
    if not tasks:
        return {}
    if gpu["tier"] in ("LOW_16", "CPU"):
        emit({"stage": "broll_skipped", "reason": f"tier_{gpu['tier']}_insufficient_vram"})
        return {}

    results: dict[str, dict[str, Any]] = {}
    pending: list[dict[str, Any]] = []
    for task in tasks[:2]:  # Hard GPU budget: max 2 B-roll clips per episode
        bid = task["id"]
        ckey = task["cacheKey"]
        cached = cache_dir / f"broll_{ckey}.mp4"
        dest = out_dir / "broll" / f"{bid}.mp4"
        dest.parent.mkdir(parents=True, exist_ok=True)
        if cached.exists() and cached.stat().st_size > 16384:
            shutil.copy2(cached, dest)
            results[bid] = {"src": f"broll/{bid}.mp4", "cached": True}
            emit({"stage": "broll", "id": bid, "cached": True})
        else:
            pending.append(task)

    if not pending:
        return results
    if gpu["vramGb"] < 12.0:
        emit({"stage": "art_skipped", "reason": f"vram_{gpu['vramGb']}gb_below_12gb_minimum"})
        return results

    import torch
    from PIL import Image

    dtype = torch.bfloat16 if gpu["bf16"] else torch.float16
    pipe = None
    engine_used = None
    candidates = ("wan22-i2v-4step", "ltx23-distilled", "ltx-video") if gpu["tier"] == "HIGH_80" else ("ltx23-distilled", "ltx-video")

    for name in candidates:
        try:
            if name == "wan22-i2v-4step":
                from diffusers import FlowMatchEulerDiscreteScheduler, WanImageToVideoPipeline
                from huggingface_hub import hf_hub_download

                pipe = WanImageToVideoPipeline.from_pretrained("Wan-AI/Wan2.2-I2V-A14B-Diffusers", torch_dtype=dtype)
                pipe.scheduler = FlowMatchEulerDiscreteScheduler.from_config(pipe.scheduler.config, shift=5.0)
                hi = hf_hub_download("lightx2v/Wan2.2-Lightning", "Wan2.2-I2V-A14B-4steps-lora-rank64-Seko-V1/high_noise_model.safetensors")
                lo = hf_hub_download("lightx2v/Wan2.2-Lightning", "Wan2.2-I2V-A14B-4steps-lora-rank64-Seko-V1/low_noise_model.safetensors")
                pipe.load_lora_weights(hi, adapter_name="high_noise")
                pipe.load_lora_weights(lo, adapter_name="low_noise", load_into_transformer_2=True)
                pipe.set_adapters(["high_noise", "low_noise"], adapter_weights=[1.0, 1.0])
                pipe.to("cuda")
            elif name == "ltx23-distilled":
                from diffusers import LTX2ImageToVideoPipeline

                pipe = LTX2ImageToVideoPipeline.from_pretrained("diffusers/LTX-2.3-Distilled-Diffusers", torch_dtype=dtype)
                pipe.enable_model_cpu_offload()
            else:
                from diffusers import LTXImageToVideoPipeline

                pipe = LTXImageToVideoPipeline.from_pretrained("Lightricks/LTX-Video", torch_dtype=dtype)
                pipe.enable_model_cpu_offload()
            engine_used = name
            emit({"stage": "broll_loaded", "engine": engine_used})
            break
        except Exception as exc:
            print(f"[broll] Could not load {name}: {exc}", file=sys.stderr)

    if pipe is None or engine_used is None:
        emit({"stage": "broll_skipped", "reason": "no_i2v_pipeline_available"})
        return results

    try:
        for task in pending:
            bid = task["id"]
            ckey = task["cacheKey"]
            seed_art = art_results.get(task["seedArtId"])
            if not seed_art:
                continue
            seed_path = out_dir / seed_art["src"]
            if not seed_path.exists():
                continue
            init_img = Image.open(seed_path).convert("RGB")
            motion = (
                f"{task.get('motionPrompt', 'Subtle slow cinematic push-in, gentle ambient light shimmer, smooth 24fps motion')}. "
                "Maintain exact dark obsidian composition, subtle editorial motion only, no morphing, no text."
            )
            gen = torch.Generator(device="cuda" if gpu["tier"] == "HIGH_80" else "cpu").manual_seed(int(task["seed"]))
            t0 = time.time()
            if engine_used == "wan22-i2v-4step":
                w, h = (480, 832) if gpu["vramGb"] < 75 else (576, 1024)
                out = pipe(
                    image=init_img.resize((w, h)),
                    prompt=motion,
                    width=w,
                    height=h,
                    num_frames=81,
                    num_inference_steps=4,
                    guidance_scale=1.0,
                    generator=gen,
                )
                frames = out.frames[0]
            elif engine_used == "ltx23-distilled":
                w, h = 512, 896
                out = pipe(
                    image=init_img.resize((w, h)),
                    prompt=motion,
                    width=w,
                    height=h,
                    num_frames=97,
                    num_inference_steps=8,
                    guidance_scale=1.0,
                    generator=gen,
                    return_dict=False,
                )
                frames = out[0][0] if isinstance(out, tuple) else out.frames[0]
            else:
                w, h = 480, 832
                out = pipe(
                    image=init_img.resize((w, h)),
                    prompt=motion,
                    negative_prompt="worst quality, flicker, jitter, text, distortion",
                    width=w,
                    height=h,
                    num_frames=81,
                    num_inference_steps=24,
                    generator=gen,
                )
                frames = out.frames[0]

            cached = cache_dir / f"broll_{ckey}.mp4"
            dest = out_dir / "broll" / f"{bid}.mp4"
            encode_frames_mp4(list(frames), cached, fps=24)
            shutil.copy2(cached, dest)
            elapsed = round(time.time() - t0, 2)
            results[bid] = {"src": f"broll/{bid}.mp4", "engine": engine_used, "seconds": elapsed, "cached": False}
            emit({"stage": "broll", "id": bid, "engine": engine_used, "seconds": elapsed})
    finally:
        del pipe
        cleanup_cuda()

    return results


# ── Stage 5: Fast PIL Document / Chart / Screenshot Classifier ───────────────

def classify_source_image(image_path: Path) -> dict[str, Any]:
    """10ms PIL heuristic detecting tables, benchmark charts, tweets, and UI docs for uncropped framing."""
    try:
        from PIL import Image, ImageFilter
        import numpy as np

        img = Image.open(image_path).convert("RGB")
        w, h = img.size
        ar = round(w / max(1, h), 3)
        small = img.resize((256, max(64, int(256 * h / max(1, w)))))
        arr = np.asarray(small, dtype=np.float32)
        # Near-white or uniform flat UI canvas share (common in benchmarks, papers, tweets, terminal cards).
        gray = arr.mean(axis=2)
        near_white = float(np.mean(gray > 235.0))
        near_dark_flat = float(np.mean(gray < 28.0))
        edges = np.asarray(small.convert("L").filter(ImageFilter.FIND_EDGES), dtype=np.float32)
        sharp_edge_ratio = float(np.mean(edges > 45.0))
        # High monochrome background + crisp text/grid edges OR extreme table aspect ratio.
        is_doc = bool(
            (near_white > 0.42 and sharp_edge_ratio > 0.04)
            or (near_dark_flat > 0.55 and sharp_edge_ratio > 0.05)
            or ar > 2.05
            or ar < 0.78
        )
        return {"width": w, "height": h, "aspectRatio": ar, "isDocumentOrChart": is_doc}
    except Exception:
        return {"width": 0, "height": 0, "aspectRatio": 1.778, "isDocumentOrChart": False}


# ── Stage 6: Section-Aware Broadcast Music Stems (ACE-Step 1.5, MIT) ─────────

def run_bgm_stage(
    bgm_task: dict[str, Any] | None,
    out_dir: Path,
    cache_dir: Path,
    gpu: dict[str, Any],
) -> dict[str, Any]:
    if not bgm_task:
        return {"fallbackRequired": True}

    ckey = bgm_task["cacheKey"]
    bpm = int(bgm_task.get("bpm", 110))
    duration = max(30, min(120, int(math.ceil(bgm_task.get("durationSec", 80)))))
    want_egg = bool(bgm_task.get("withEgg", False))
    bgm_dir = out_dir / "bgm"
    bgm_dir.mkdir(parents=True, exist_ok=True)

    cached_main = cache_dir / f"bgm_main_{ckey}.flac"
    cached_egg = cache_dir / f"bgm_egg_{ckey}.flac"
    if cached_main.exists() and (not want_egg or cached_egg.exists()):
        shutil.copy2(cached_main, bgm_dir / "stem_main.flac")
        res: dict[str, Any] = {"mainPath": "bgm/stem_main.flac", "bpm": bpm, "engine": "ace-step-1.5", "cached": True}
        if want_egg and cached_egg.exists():
            shutil.copy2(cached_egg, bgm_dir / "stem_egg.flac")
            res["eggPath"] = "bgm/stem_egg.flac"
        emit({"stage": "bgm", "cached": True})
        return res

    try:
        from acestep.handler import AceStepHandler
        from acestep.inference import GenerationConfig, GenerationParams, generate_music
        from acestep.llm_inference import LLMHandler
    except Exception as exc:
        print(f"[bgm] ACE-Step 1.5 unavailable ({exc}); local warm Rhodes fallback will be used.", file=sys.stderr)
        emit({"stage": "bgm_fallback", "reason": str(exc)})
        return {"fallbackRequired": True, "bpm": bpm}

    dit_handler = None
    llm_handler = None
    try:
        t0 = time.time()
        project_root = os.environ.get("ACESTEP_ROOT", "/content/ace-step-1.5")
        ckpt_dir = os.environ.get("ACESTEP_CHECKPOINTS", "/content/hf-cache/ace-step-1.5")
        dit_handler = AceStepHandler()
        dit_handler.initialize_service(project_root=project_root, config_path="acestep-v15-turbo", device="cuda")
        llm_handler = LLMHandler()
        llm_handler.initialize(checkpoint_dir=ckpt_dir, lm_model_path="acestep-5Hz-lm-0.6B", backend="pt", device="cuda")

        main_caption = (
            f"instrumental modern broadcast tech news underscore, crisp minimalist Rhodes electric piano, "
            f"warm analog sub bass, tight muted percussive pulse, subtle atmospheric synth shimmer, "
            f"clean editorial sophistication like Bloomberg Quicktake, {bpm} bpm, A minor, no vocals, "
            f"no lead melody, wide clean midrange space for voiceover, {bgm_task.get('genre', 'modern_tech_pulse')}"
        )
        r_main = generate_music(
            dit_handler,
            llm_handler,
            GenerationParams(caption=main_caption, bpm=bpm, duration=duration, instrumental=True),
            GenerationConfig(batch_size=1, audio_format="flac"),
            save_dir=str(bgm_dir / "_tmp_main"),
        )
        if not r_main.success or not r_main.audios:
            raise RuntimeError(getattr(r_main, "error", "ACE-Step main stem failed"))
        shutil.copy2(r_main.audios[0]["path"], cached_main)
        shutil.copy2(cached_main, bgm_dir / "stem_main.flac")
        shutil.rmtree(bgm_dir / "_tmp_main", ignore_errors=True)

        res = {"mainPath": "bgm/stem_main.flac", "bpm": bpm, "engine": "ace-step-1.5", "seconds": round(time.time() - t0, 2), "cached": False}
        if want_egg:
            egg_caption = (
                f"minimalist playful dry pizzicato strings and crisp wooden marimba groove, "
                f"light witty comedic tech podcast bumper, sparse and quirky, {bpm} bpm, A minor, instrumental, no vocals"
            )
            r_egg = generate_music(
                dit_handler,
                llm_handler,
                GenerationParams(caption=egg_caption, bpm=bpm, duration=20, instrumental=True),
                GenerationConfig(batch_size=1, audio_format="flac"),
                save_dir=str(bgm_dir / "_tmp_egg"),
            )
            if r_egg.success and r_egg.audios:
                shutil.copy2(r_egg.audios[0]["path"], cached_egg)
                shutil.copy2(cached_egg, bgm_dir / "stem_egg.flac")
                res["eggPath"] = "bgm/stem_egg.flac"
            shutil.rmtree(bgm_dir / "_tmp_egg", ignore_errors=True)

        emit({"stage": "bgm", "engine": "ace-step-1.5", "seconds": res["seconds"]})
        return res
    except Exception as exc:
        print(f"[bgm] ACE-Step generation error ({exc}); falling back cleanly.", file=sys.stderr)
        emit({"stage": "bgm_fallback", "reason": str(exc)})
        return {"fallbackRequired": True, "bpm": bpm}
    finally:
        dit_handler = None
        llm_handler = None
        cleanup_cuda()


# ── Main Orchestrator ────────────────────────────────────────────────────────

def run_voice_and_listen_stages(
    manifest: dict[str, Any],
    out_dir: Path,
    cache_dir: Path,
    gpu: dict[str, Any],
) -> tuple[str, dict[str, dict[str, Any]]]:
    import soundfile as sf

    voice_dir = out_dir / "voice"
    voice_dir.mkdir(parents=True, exist_ok=True)
    beats: list[dict[str, Any]] = manifest.get("voiceBeats", [])
    lexicon: dict[str, Any] = manifest.get("lexicon", {})
    max_attempts = int(manifest.get("maxRetakes", 3))
    results: dict[str, dict[str, Any]] = {}
    pending: list[dict[str, Any]] = []

    for b in beats:
        bid = b["id"]
        ckey = b["cacheKey"]
        cached_meta = cache_dir / f"voice_{ckey}.json"
        cached_wav = cache_dir / f"voice_{ckey}.wav"
        if cached_meta.exists() and cached_wav.exists() and cached_wav.stat().st_size > 1024:
            shutil.copy2(cached_wav, voice_dir / f"{bid}.wav")
            meta = json.loads(cached_meta.read_text(encoding="utf-8"))
            meta["wavPath"] = f"voice/{bid}.wav"
            meta["cached"] = True
            results[bid] = meta
            emit({"stage": "tts", "beatId": bid, "cached": True, "seconds": meta["durationSec"]})
        else:
            pending.append(b)

    if not pending:
        return str(manifest.get("ttsEngine", "cosyvoice3")), results

    # Keep track of best candidate across escalating attempts (0, 1, 2).
    candidates: dict[str, dict[str, Any]] = {}
    to_speak = list(pending)
    active_engine = str(manifest.get("ttsEngine", "auto"))
    ref_audio = manifest.get("refAudio")
    ref_text = manifest.get("refText")
    ref_f0_hz = measure_median_f0(ref_audio) if ref_audio else None
    if ref_f0_hz:
        emit({"stage": "ref_voice", "refAudio": Path(ref_audio).name, "refF0Hz": ref_f0_hz, "hasRefText": bool(ref_text)})
    base_seed = int(manifest.get("seed", 20261207))

    for attempt in range(max_attempts):
        if not to_speak:
            break
        # Stage 1: Load TTS, generate all needed beats for this attempt, then unload cleanly.
        tts = TtsRunner(active_engine, ref_audio, ref_text, gpu)
        active_engine = tts.engine
        attempt_files: dict[str, tuple[Path, str, float, dict[str, float]]] = {}
        try:
            for idx, b in enumerate(to_speak):
                bid = b["id"]
                emotion = b.get("emotion", "analytical")
                instruct = b.get("instructOverride") or DEFAULT_EMOTION_INSTRUCTS.get(emotion, DEFAULT_EMOTION_INSTRUCTS["analytical"])
                spoken_in = b["narrationSpoken"]
                if attempt == 1 and bid in candidates:
                    spoken_in = expand_missing_tokens(spoken_in, candidates[bid]["qa"]["missingEntities"], lexicon)
                elif attempt >= 2:
                    instruct = "吐字极其清晰准确的科技主理人，语速适中平稳，英文专有名词清楚读出"
                    if bid in candidates:
                        spoken_in = expand_missing_tokens(spoken_in, candidates[bid]["qa"]["missingEntities"], lexicon)

                seed = base_seed + attempt * 97
                raw_wav, raw_sr = tts.synthesize(spoken_in, instruct, seed=seed, pace=b.get("pace", "medium"))
                wav48, dur, stats = resample_and_trim_voice(raw_wav, raw_sr, 48000)
                wav_path = voice_dir / f"{bid}_a{attempt}.wav"
                sf.write(str(wav_path), wav48, 48000, subtype="PCM_16")
                emo_mult = EMOTION_TEMPO_MULT.get(emotion, 1.0)
                beat_tempo = float(b.get("tempo", manifest.get("tempo", 1.0))) * emo_mult
                if abs(beat_tempo - 1.0) >= 0.01:
                    dur = apply_tempo_wav(wav_path, beat_tempo)
                attempt_files[bid] = (wav_path, spoken_in, dur, stats)
                emit({"stage": "tts", "beatId": bid, "attempt": attempt, "engine": active_engine, "seconds": round(dur, 2)})
        finally:
            tts.unload()

        # Stage 2: Load ForcedAligner + ASR (sequential on <14 GB GPUs), verify every beat, escalate only failures.
        listener = ListenRunner(gpu)
        next_retry: list[dict[str, Any]] = []
        try:
            batch_in = [(b["id"], str(attempt_files[b["id"]][0]), attempt_files[b["id"]][1]) for b in to_speak]
            heard_batch = listener.batch_align_and_transcribe(batch_in)
            for b in to_speak:
                bid = b["id"]
                wav_path, spoken_used, dur, stats = attempt_files[bid]
                words, heard = heard_batch[bid]
                beat_f0_hz = measure_median_f0(wav_path)
                qa = verify_beat_qa(
                    b["narrationDisplay"],
                    spoken_used,
                    heard,
                    dur,
                    stats,
                    b.get("pronunciationHints", []),
                    lexicon,
                    beat_f0_hz=beat_f0_hz,
                    ref_f0_hz=ref_f0_hz,
                )
                cand = {
                    "wavFile": wav_path,
                    "spokenUsed": spoken_used,
                    "durationSec": round(dur, 3),
                    "wordsSpoken": words,
                    "asrHeard": heard,
                    "asrWarnings": qa["problems"],
                    "beatF0Hz": beat_f0_hz,
                    "refF0Hz": ref_f0_hz,
                    "f0DeviationPct": qa["f0DeviationPct"],
                    "qa": qa,
                    "attempts": attempt + 1,
                }
                prev = candidates.get(bid)
                if prev is None or cand["qa"]["errorScore"] < prev["qa"]["errorScore"]:
                    candidates[bid] = cand
                emit({"stage": "listen", "beatId": bid, "attempt": attempt, "ok": qa["ok"], "errorScore": qa["errorScore"], "f0Hz": beat_f0_hz, "f0DevPct": qa["f0DeviationPct"]})
                if not qa["ok"]:
                    next_retry.append(b)
        finally:
            listener.unload()

        to_speak = next_retry

    # Finalize winning take per beat and persist to SHA-256 cache.
    for b in pending:
        bid = b["id"]
        ckey = b["cacheKey"]
        win = candidates[bid]
        final_wav = voice_dir / f"{bid}.wav"
        shutil.copy2(win["wavFile"], final_wav)
        shutil.copy2(final_wav, cache_dir / f"voice_{ckey}.wav")
        meta = {
            "wavPath": f"voice/{bid}.wav",
            "durationSec": win["durationSec"],
            "spokenUsed": win["spokenUsed"],
            "wordsSpoken": win["wordsSpoken"],
            "asrHeard": win["asrHeard"],
            "asrWarnings": win["asrWarnings"],
            "beatF0Hz": win.get("beatF0Hz"),
            "refF0Hz": win.get("refF0Hz"),
            "f0DeviationPct": win.get("f0DeviationPct"),
            "attempts": win["attempts"],
            "cached": False,
        }
        (cache_dir / f"voice_{ckey}.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
        results[bid] = meta
        # Remove intermediate attempt WAVs to keep output bundle tiny.
        for a in range(max_attempts):
            tmp = voice_dir / f"{bid}_a{a}.wav"
            if tmp.exists():
                tmp.unlink()

    return active_engine, results


def run_split_tts_stage(manifest: dict[str, Any], out_dir: Path, cache_dir: Path, gpu: dict[str, Any], attempt: int, only_beats: set[str] | None) -> None:
    """Runs ONLY TTS synthesis for one attempt (enables split-venv hosts like y15 where voxcpm & qwen_asr live in separate venvs)."""
    import soundfile as sf

    voice_dir = out_dir / "voice"
    voice_dir.mkdir(parents=True, exist_ok=True)
    beats: list[dict[str, Any]] = manifest.get("voiceBeats", [])
    lexicon: dict[str, Any] = manifest.get("lexicon", {})
    prev_listen_path = out_dir / f"listen-attempt-{attempt - 1}.json"
    prev_listen = json.loads(prev_listen_path.read_text(encoding="utf-8")) if (attempt > 0 and prev_listen_path.exists()) else {}

    pending: list[dict[str, Any]] = []
    cached_hits: dict[str, Any] = {}
    for b in beats:
        bid = b["id"]
        if only_beats is not None and bid not in only_beats:
            continue
        ckey = b["cacheKey"]
        cached_meta = cache_dir / f"voice_{ckey}.json"
        cached_wav = cache_dir / f"voice_{ckey}.wav"
        if attempt == 0 and cached_meta.exists() and cached_wav.exists() and cached_wav.stat().st_size > 1024:
            shutil.copy2(cached_wav, voice_dir / f"{bid}.wav")
            meta = json.loads(cached_meta.read_text(encoding="utf-8"))
            meta["wavPath"] = f"voice/{bid}.wav"
            meta["cached"] = True
            cached_hits[bid] = meta
            emit({"stage": "tts", "beatId": bid, "cached": True, "seconds": meta["durationSec"]})
        else:
            pending.append(b)

    records: dict[str, Any] = {}
    active_engine = str(manifest.get("ttsEngine", "auto"))
    if pending:
        tts = TtsRunner(active_engine, manifest.get("refAudio"), manifest.get("refText"), gpu)
        active_engine = tts.engine
        base_seed = int(manifest.get("seed", 20261207))
        try:
            for idx, b in enumerate(pending):
                bid = b["id"]
                emotion = b.get("emotion", "analytical")
                instruct = b.get("instructOverride") or DEFAULT_EMOTION_INSTRUCTS.get(emotion, DEFAULT_EMOTION_INSTRUCTS["analytical"])
                spoken_in = b["narrationSpoken"]
                prev_missing = prev_listen.get("beats", {}).get(bid, {}).get("qa", {}).get("missingEntities", [])
                if attempt == 1 and prev_missing:
                    spoken_in = expand_missing_tokens(spoken_in, prev_missing, lexicon)
                elif attempt >= 2:
                    instruct = "吐字极其清晰准确的科技主理人，语速适中平稳，英文专有名词清楚读出"
                    if prev_missing:
                        spoken_in = expand_missing_tokens(spoken_in, prev_missing, lexicon)
                seed = base_seed + idx * 13 + attempt * 97
                raw_wav, raw_sr = tts.synthesize(spoken_in, instruct, seed=seed, pace=b.get("pace", "medium"))
                wav48, dur, stats = resample_and_trim_voice(raw_wav, raw_sr, 48000)
                wav_path = voice_dir / f"{bid}_a{attempt}.wav"
                sf.write(str(wav_path), wav48, 48000, subtype="PCM_16")
                beat_tempo = float(b.get("tempo", manifest.get("tempo", 1.0)))
                if abs(beat_tempo - 1.0) >= 0.01:
                    dur = apply_tempo_wav(wav_path, beat_tempo)
                records[bid] = {
                    "wavFile": str(wav_path),
                    "spokenUsed": spoken_in,
                    "durationSec": round(dur, 3),
                    "audioStats": stats,
                }
                emit({"stage": "tts", "beatId": bid, "attempt": attempt, "engine": active_engine, "seconds": round(dur, 2)})
        finally:
            tts.unload()

    state = {"attempt": attempt, "ttsEngine": active_engine, "cached": cached_hits, "generated": records}
    (out_dir / f"tts-attempt-{attempt}.json").write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    emit({"stage": "tts_done", "attempt": attempt, "engine": active_engine, "generatedCount": len(records), "cachedCount": len(cached_hits)})


def run_split_listen_stage(manifest: dict[str, Any], out_dir: Path, gpu: dict[str, Any], attempt: int) -> None:
    """Runs ONLY ForcedAligner + ASR verification on one split-venv TTS attempt."""
    tts_state = json.loads((out_dir / f"tts-attempt-{attempt}.json").read_text(encoding="utf-8"))
    generated: dict[str, Any] = tts_state.get("generated", {})
    beats_by_id = {b["id"]: b for b in manifest.get("voiceBeats", [])}
    lexicon: dict[str, Any] = manifest.get("lexicon", {})

    evaluated: dict[str, Any] = {}
    failed_beats: list[str] = []
    if generated:
        listener = ListenRunner(gpu)
        try:
            batch_in = [(bid, rec["wavFile"], rec["spokenUsed"]) for bid, rec in generated.items()]
            heard_batch = listener.batch_align_and_transcribe(batch_in)
            for bid, rec in generated.items():
                b = beats_by_id[bid]
                words, heard = heard_batch[bid]
                qa = verify_beat_qa(
                    b["narrationDisplay"],
                    rec["spokenUsed"],
                    heard,
                    rec["durationSec"],
                    rec["audioStats"],
                    b.get("pronunciationHints", []),
                    lexicon,
                )
                evaluated[bid] = {
                    "wavFile": rec["wavFile"],
                    "spokenUsed": rec["spokenUsed"],
                    "durationSec": rec["durationSec"],
                    "wordsSpoken": words,
                    "asrHeard": heard,
                    "asrWarnings": qa["problems"],
                    "qa": qa,
                    "attempt": attempt,
                }
                emit({"stage": "listen", "beatId": bid, "attempt": attempt, "ok": qa["ok"], "errorScore": qa["errorScore"]})
                if not qa["ok"]:
                    failed_beats.append(bid)
        finally:
            listener.unload()

    out_state = {"attempt": attempt, "ttsEngine": tts_state.get("ttsEngine", "voxcpm2-ctrl"), "beats": evaluated, "failedBeats": failed_beats}
    (out_dir / f"listen-attempt-{attempt}.json").write_text(json.dumps(out_state, ensure_ascii=False, indent=2), encoding="utf-8")
    emit({"stage": "listen_done", "attempt": attempt, "failedBeats": failed_beats})


def run_split_finalize_stage(manifest: dict[str, Any], out_dir: Path, cache_dir: Path, gpu: dict[str, Any], archive_out: str | None) -> None:
    """Selects winning take across split-venv attempts, caches by SHA-256, writes worker-result.json & archive."""
    voice_dir = out_dir / "voice"
    voice_dir.mkdir(parents=True, exist_ok=True)
    beats: list[dict[str, Any]] = manifest.get("voiceBeats", [])
    max_attempts = int(manifest.get("maxRetakes", 3))

    cached_results: dict[str, Any] = {}
    tts0_path = out_dir / "tts-attempt-0.json"
    tts_engine = str(manifest.get("ttsEngine", "voxcpm2-ctrl"))
    if tts0_path.exists():
        tts0 = json.loads(tts0_path.read_text(encoding="utf-8"))
        cached_results = tts0.get("cached", {})
        tts_engine = tts0.get("ttsEngine", tts_engine)

    best: dict[str, Any] = {}
    for a in range(max_attempts):
        lp = out_dir / f"listen-attempt-{a}.json"
        if not lp.exists():
            continue
        ld = json.loads(lp.read_text(encoding="utf-8"))
        for bid, rec in ld.get("beats", {}).items():
            prev = best.get(bid)
            if prev is None or rec["qa"]["errorScore"] < prev["qa"]["errorScore"]:
                best[bid] = {**rec, "attempts": a + 1}

    voice_results: dict[str, Any] = {}
    for b in beats:
        bid = b["id"]
        ckey = b["cacheKey"]
        if bid in cached_results:
            voice_results[bid] = cached_results[bid]
            continue
        win = best.get(bid)
        if not win:
            raise RuntimeError(f"Missing evaluated audio for beat {bid}")
        final_wav = voice_dir / f"{bid}.wav"
        shutil.copy2(win["wavFile"], final_wav)
        shutil.copy2(final_wav, cache_dir / f"voice_{ckey}.wav")
        meta = {
            "wavPath": f"voice/{bid}.wav",
            "durationSec": win["durationSec"],
            "spokenUsed": win["spokenUsed"],
            "wordsSpoken": win["wordsSpoken"],
            "asrHeard": win["asrHeard"],
            "asrWarnings": win["asrWarnings"],
            "beatF0Hz": win.get("beatF0Hz"),
            "refF0Hz": win.get("refF0Hz"),
            "f0DeviationPct": win.get("f0DeviationPct"),
            "attempts": win["attempts"],
            "cached": False,
        }
        (cache_dir / f"voice_{ckey}.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
        voice_results[bid] = meta
        for a in range(max_attempts):
            tmp = voice_dir / f"{bid}_a{a}.wav"
            if tmp.exists():
                tmp.unlink()

    # Clean attempt scratch json before packing outputs.tar.gz.
    for a in range(max_attempts):
        for prefix in ("tts-attempt-", "listen-attempt-"):
            p = out_dir / f"{prefix}{a}.json"
            if p.exists():
                p.unlink()

    source_meta: dict[str, dict[str, Any]] = {}
    manifest_dir = Path(manifest.get("_manifestDir", str(out_dir)))
    for key, rel in (manifest.get("sourceImages") or {}).items():
        p = manifest_dir / rel
        if p.exists():
            source_meta[key] = classify_source_image(p)

    summary = {
        "date": manifest.get("date"),
        "gpu": gpu,
        "ttsEngine": tts_engine,
        "voice": voice_results,
        "art": {},
        "broll": {},
        "sourceImageMeta": source_meta,
        "bgm": {"fallbackRequired": True, "bpm": int((manifest.get("bgmTask") or {}).get("bpm", 110))},
        "timingsMs": {},
    }
    result_path = out_dir / "worker-result.json"
    result_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    if archive_out:
        archive = Path(archive_out).resolve()
        archive.parent.mkdir(parents=True, exist_ok=True)
        with tarfile.open(archive, "w:gz") as tf:
            tf.add(out_dir, arcname=".")
        emit({"stage": "archived", "archive": str(archive), "bytes": archive.stat().st_size})
    emit({"stage": "done", "result": str(result_path)})


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--cache-dir", default=os.environ.get("EACC_GPU_CACHE", "/content/eacc-cache"))
    parser.add_argument("--hf-home", default=None, help="Override HF_HOME (e.g. /content/hf-cache on Colab; omit on SSH hosts to reuse ~/.cache/huggingface)")
    parser.add_argument("--archive-out", default=None)
    parser.add_argument("--stage", choices=["all", "tts", "listen", "finalize"], default="all")
    parser.add_argument("--attempt", type=int, default=0)
    parser.add_argument("--beats", default=None, help="Comma-separated beat IDs for split retry")
    args = parser.parse_args()

    t_start = time.time()
    manifest_path = Path(args.manifest).resolve()
    out_dir = Path(args.out_dir).resolve()
    cache_dir = Path(args.cache_dir).expanduser().resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    cache_dir.mkdir(parents=True, exist_ok=True)
    if args.hf_home:
        os.environ["HF_HOME"] = str(Path(args.hf_home).expanduser().resolve())

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["_manifestDir"] = str(manifest_path.parent)
    # CRITICAL: Resolve relative refAudio / styleAnchor paths against manifest_path.parent (never cwd!).
    if manifest.get("refAudio") and not Path(str(manifest["refAudio"])).is_absolute():
        manifest["refAudio"] = str((manifest_path.parent / str(manifest["refAudio"])).resolve())
    if manifest.get("styleAnchor") and not Path(str(manifest["styleAnchor"])).is_absolute():
        manifest["styleAnchor"] = str((manifest_path.parent / str(manifest["styleAnchor"])).resolve())
    gpu = detect_gpu_profile()
    emit({"stage": "init", "gpu": gpu, "date": manifest.get("date"), "mode": args.stage})

    if args.stage == "tts":
        only = set(x.strip() for x in args.beats.split(",") if x.strip()) if args.beats else None
        run_split_tts_stage(manifest, out_dir, cache_dir, gpu, args.attempt, only)
        return
    if args.stage == "listen":
        run_split_listen_stage(manifest, out_dir, gpu, args.attempt)
        return
    if args.stage == "finalize":
        run_split_finalize_stage(manifest, out_dir, cache_dir, gpu, args.archive_out)
        return

    timings: dict[str, int] = {}

    # 1 & 2. Voice TTS + ForcedAligner + ASR QA Loop (skip when hybrid voice handled via ElevenLabs)
    t0 = time.time()
    if manifest.get("voiceBeats"):
        tts_engine, voice_results = run_voice_and_listen_stages(manifest, out_dir, cache_dir, gpu)
    else:
        tts_engine, voice_results = str(manifest.get("ttsEngine", "elevenlabs")), {}
    timings["voiceAndAlignMs"] = int((time.time() - t0) * 1000)

    # 3. Editorial Key Art + Cover (max 4 assets)
    t0 = time.time()
    art_results = run_editorial_art_stage(
        manifest.get("artTasks", []),
        str(manifest.get("theme", "amber")),
        manifest.get("styleAnchor"),
        out_dir,
        cache_dir,
        gpu,
    )
    timings["artMs"] = int((time.time() - t0) * 1000)

    # 4. Cinematic I2V B-Roll (max 2 beats)
    t0 = time.time()
    broll_results = run_broll_stage(manifest.get("brollTasks", []), art_results, out_dir, cache_dir, gpu)
    timings["brollMs"] = int((time.time() - t0) * 1000)

    # 5. Classify uploaded source images for uncropped source_evidence framing
    source_meta: dict[str, dict[str, Any]] = {}
    for key, rel in (manifest.get("sourceImages") or {}).items():
        p = manifest_path.parent / rel
        if p.exists():
            source_meta[key] = classify_source_image(p)

    # 6. Section-aware BGM stems (ACE-Step 1.5)
    t0 = time.time()
    bgm_result = run_bgm_stage(manifest.get("bgmTask"), out_dir, cache_dir, gpu)
    timings["bgmMs"] = int((time.time() - t0) * 1000)
    timings["totalMs"] = int((time.time() - t_start) * 1000)

    summary = {
        "date": manifest.get("date"),
        "gpu": gpu,
        "ttsEngine": tts_engine,
        "voice": voice_results,
        "art": art_results,
        "broll": broll_results,
        "sourceImageMeta": source_meta,
        "bgm": bgm_result,
        "timingsMs": timings,
    }
    result_path = out_dir / "worker-result.json"
    result_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    if args.archive_out:
        archive = Path(args.archive_out).resolve()
        archive.parent.mkdir(parents=True, exist_ok=True)
        with tarfile.open(archive, "w:gz") as tf:
            tf.add(out_dir, arcname=".")
        emit({"stage": "archived", "archive": str(archive), "bytes": archive.stat().st_size})

    emit({"stage": "done", "result": str(result_path), "timingsMs": timings})


if __name__ == "__main__":
    main()
