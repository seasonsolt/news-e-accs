#!/usr/bin/env python3
"""Generate enhanced 3840 × 1280 daily panoramas from their original PNGs.

Uses the established local Real-ESRGAN x4plus pipeline and cwebp. Existing
800/1600 banners and mail headers are audited and never rewritten.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from PIL import Image, __version__ as PILLOW_VERSION

ROOT = Path(__file__).resolve().parents[3]
ART = ROOT / "tools/art/daily-editions"
OUTPUT = ROOT / "apps/web/public/media/art/daily-editions"
MANIFEST = ART / "upscale-manifest.json"
MODEL = "realesrgan-x4plus"
SIZE = (3840, 1280)


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def image_info(path):
    with Image.open(path) as image:
        image.load()
        width, height = image.size
    return {"width": width, "height": height, "bytes": path.stat().st_size, "sha256": sha256(path)}


def save_manifest(value):
    temporary = MANIFEST.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")
    temporary.replace(MANIFEST)


def verify_protected(protected):
    for relative, expected in protected.items():
        if sha256(ROOT / relative) != expected:
            raise ValueError(f"An existing published asset changed: {relative}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--jobs", type=int, choices=(1, 2), default=2)
    parser.add_argument("--only", action="append", default=[], help="Process one ID, repeatable.")
    args = parser.parse_args()
    started = time.monotonic()
    binary = args.binary.expanduser().resolve()
    encoder = shutil.which("cwebp")
    if not binary.is_file() or not os.access(binary, os.X_OK) or not encoder:
        raise ValueError("An executable Real-ESRGAN binary and cwebp are required")
    models = binary.parent / "models"
    model_files = [models / f"{MODEL}.{extension}" for extension in ("bin", "param")]
    profile = {
        "model": MODEL,
        "modelSource": "https://github.com/xinntao/Real-ESRGAN-ncnn-vulkan",
        "modelScale": 4,
        "neuralOptions": ["-n", MODEL, "-s", "4", "-j", "1:2:2"],
        "outputWidth": SIZE[0], "outputHeight": SIZE[1],
        "encoderOptions": ["-q", "90", "-m", "6", "-mt"],
        "resampling": "Pillow.Image.Resampling.LANCZOS",
        "pillowVersion": PILLOW_VERSION,
        "blend": {"neuralWeight": 0.5, "originalWeight": 0.5, "colorSpace": "sRGB", "method": "Pillow.Image.blend"},
        "binarySha256": sha256(binary),
        "modelFiles": {path.name: sha256(path) for path in model_files},
        "encoderSha256": sha256(Path(encoder).resolve()),
        "crop": "none",
        "additionalSharpening": "none",
    }
    profile_hash = hashlib.sha256(json.dumps(profile, sort_keys=True).encode()).hexdigest()
    protected = {
        str(path.relative_to(ROOT)): sha256(path)
        for path in sorted(OUTPUT.iterdir())
        if path.is_file() and not path.name.endswith("-3840.webp")
    }
    manifest = json.loads(MANIFEST.read_text()) if MANIFEST.exists() else {
        "profiles": {},
        "protectedPublishedAssets": protected, "images": {},
    }
    # Toolchains are recorded per generation, so new IDs can use another supported
    # machine without invalidating the byte-identical outputs already published.
    if "profile" in manifest:
        previous_hash = manifest.pop("profileSha256")
        manifest["profiles"] = {previous_hash: manifest.pop("profile")}
        for record in manifest["images"].values():
            record["profileSha256"] = previous_hash
    verify_protected(manifest["protectedPublishedAssets"])
    sources = sorted((ART / "originals").glob("*.png"))
    ids = set(args.only)
    available = {path.stem for path in sources}
    if ids - available:
        raise ValueError(f"Unknown artwork IDs: {sorted(ids - available)}")
    sources = [path for path in sources if not ids or path.stem in ids]
    state = ROOT / ".data/daily-art-upscale"
    state.mkdir(parents=True, exist_ok=True)
    logs = state / "logs"
    logs.mkdir(exist_ok=True)
    pending = []
    for source in sources:
        if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", source.stem):
            raise ValueError(f"Unsafe artwork ID: {source.stem}")
        info = image_info(source)
        if info["width"] < 1600 or abs(info["width"] / info["height"] - 3) > 0.01:
            raise ValueError(f"Expected a full-width 3:1 original: {source}")
        output = OUTPUT / f"{source.stem}-3840.webp"
        previous = manifest["images"].get(source.stem)
        if previous and previous["source"]["sha256"] != info["sha256"]:
            raise ValueError(f"The original of a recorded 4K output changed: {source}")
        if output.exists() and previous:
            if previous["output"] != image_info(output):
                raise ValueError(f"A recorded 4K output changed: {output}")
            continue
        pending.append((source, info, output, previous))
    save_manifest(manifest)
    print(f"START sources={len(sources)} completed={len(sources) - len(pending)} pending={len(pending)} jobs={args.jobs}", flush=True)

    def enhance(job):
        source, info, output, previous = job
        began = time.monotonic()
        with tempfile.TemporaryDirectory(prefix=source.stem + "-", dir=state) as directory:
            directory = Path(directory)
            neural = directory / "x4.png"
            encoded = directory / "3840.webp"
            blended = directory / "blend.png"
            with (logs / f"{source.stem}.log").open("w") as log:
                subprocess.run([str(binary), "-i", str(source), "-o", str(neural), "-m", str(models), *profile["neuralOptions"]], stdout=log, stderr=subprocess.STDOUT, check=True)
                enhanced = image_info(neural)
                if (enhanced["width"], enhanced["height"]) != (info["width"] * 4, info["height"] * 4):
                    raise ValueError(f"The neural model did not produce an actual 4x image: {source.stem}")
                with Image.open(source) as original_image, Image.open(neural) as neural_image:
                    original = original_image.convert("RGB").resize(SIZE, Image.Resampling.LANCZOS)
                    restored = neural_image.convert("RGB").resize(SIZE, Image.Resampling.LANCZOS)
                    Image.blend(original, restored, profile["blend"]["neuralWeight"]).save(blended)
                subprocess.run([encoder, "-quiet", *profile["encoderOptions"], str(blended), "-o", str(encoded)], stdout=log, stderr=subprocess.STDOUT, check=True)
            result = image_info(encoded)
            if (result["width"], result["height"]) != SIZE:
                raise ValueError(f"Unexpected final dimensions: {source.stem}")
            # A crash can leave a complete output before its manifest write. Recreate
            # the candidate and adopt only identical bytes; never overwrite a mismatch.
            if previous and result != previous["output"]:
                raise ValueError(f"Regeneration differs from the recorded output: {output}")
            if output.exists():
                if result != image_info(output):
                    raise ValueError(f"Regeneration differs from the unrecorded output: {output}")
            else:
                encoded.replace(output)
        return {
            "profileSha256": profile_hash,
            "source": {"path": str(source.relative_to(ROOT)), **info},
            "neuralWidth": enhanced["width"], "neuralHeight": enhanced["height"],
            "outputPath": str(output.relative_to(ROOT)), "output": result,
            "elapsedSeconds": round(time.monotonic() - began, 2),
        }

    with ThreadPoolExecutor(max_workers=args.jobs) as executor:
        futures = {executor.submit(enhance, job): job[0].stem for job in pending}
        for future in as_completed(futures):
            name = futures[future]
            record = future.result()
            manifest["profiles"][profile_hash] = profile
            manifest["images"][name] = record
            save_manifest(manifest)
            print(f"DONE {name} total={len(manifest['images'])} elapsed={time.monotonic() - started:.1f}s", flush=True)
    verify_protected(manifest["protectedPublishedAssets"])
    for source in sources:
        record = manifest["images"][source.stem]
        if record["source"]["sha256"] != sha256(source) or record["output"] != image_info(ROOT / record["outputPath"]):
            raise ValueError(f"Final source/output verification failed: {source.stem}")
    print(f"VERIFIED outputs={len(sources)} protected={len(manifest['protectedPublishedAssets'])} elapsed={time.monotonic() - started:.1f}s", flush=True)


if __name__ == "__main__":
    main()
