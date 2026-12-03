#!/usr/bin/env python3
"""Run the preselected image corpus with one model and a fixed decoding profile."""
import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ARTIFACTS = Path("artifacts/unlimited-svg")
NATIVE = Path("experiments/native-prototype/build/svgx-native-prototype")
RUNTIME = ARTIFACTS / "llama-xyl-cuda/bin/llama-mtmd-cli"
WEIGHTS = ARTIFACTS / "weights"
MODEL = WEIGHTS / "Unlimited-SVG-IQ4_XS.gguf"
PROJECTOR = WEIGHTS / "mmproj-Unlimited-SVG-BF16.gguf"


def run(case, root, profile):
    item = root / case["id"]
    item.mkdir(parents=True)
    image = item / "prepared.png"
    start = time.monotonic()
    subprocess.run([sys.executable, HERE / "prepare-input.py", case["input"], image], check=True)
    preprocess_seconds = time.monotonic() - start
    model_run, native_run = item / "iq4", item / "native"
    native_svg = native_run / "output.svg"
    subprocess.run(
        [sys.executable, HERE / "run-local.py", "--timeout", "90", native_run,
         NATIVE, "--convert", case["input"], case["mode"], native_svg],
        check=False, stdout=subprocess.DEVNULL,
    )
    sampler = (
        ["--dry-multiplier", "0.8", "--dry-allowed-length", "12",
         "--dry-penalty-last-n", "1024", "--dry-sequence-breaker", "none"]
        if profile == "dry" else []
    )
    subprocess.run(
        [sys.executable, HERE / "run-local.py", "--timeout", "180", "--gpu-monitor",
         model_run, RUNTIME, "-m", MODEL, "--mmproj", PROJECTOR, "--image", image,
         "-p", " SVG:", "--chat-template", "deepseek-ocr", "--temp", "0", "-t", "6",
         "-n", "4096", "-c", "8192", "--flash-attn", "on", "-ngl", "2", "--fit", "off",
         "--no-warmup", *sampler],
        check=False, stdout=subprocess.DEVNULL,
    )
    report = json.loads((model_run / "resources.json").read_text())
    print(case["id"], report["svg_audit"]["reason"], report.get("generation"),
          round(report["elapsed_seconds"], 2), flush=True)
    return {**case, "profile": profile, "modelRun": str(model_run), "nativeRun": str(native_run),
            "nativeSvg": str(native_svg), "model_preprocess_seconds": preprocess_seconds}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--profile", choices=["greedy", "dry"], default="dry")
    parser.add_argument("--ids", nargs="+")
    args = parser.parse_args()
    cases = json.loads((HERE / "quality-cases.json").read_text())
    if args.ids:
        if set(args.ids) - {case["id"] for case in cases}:
            parser.error("unknown fixture ID")
        cases = [case for case in cases if case["id"] in args.ids]
    for file in [NATIVE, RUNTIME, MODEL, PROJECTOR, *(Path(case["input"]) for case in cases)]:
        if not file.is_file():
            raise FileNotFoundError(file)
    args.output.mkdir(parents=True)
    manifest = []
    for case in cases:
        manifest.append(run(case, args.output, args.profile))
        (args.output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")


if __name__ == "__main__":
    main()
