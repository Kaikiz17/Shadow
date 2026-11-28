"""Merge the LoRA adapter and write a Transformers.js folder."""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from config import BASE_MODEL  # noqa: E402


def export_onnx(merged: Path, work: Path) -> None:
    work.mkdir(parents=True, exist_ok=True)
    subprocess.check_call(
        [
            "optimum-cli",
            "export",
            "onnx",
            "--model",
            str(merged),
            "--task",
            "text-generation-with-past",
            str(work),
        ]
    )


def find_onnx(work: Path) -> Path:
    candidates = sorted(work.rglob("*.onnx"))
    preferred = [path for path in candidates if path.name in {"model.onnx", "decoder_model_merged.onnx"}]
    if preferred:
        return preferred[0]
    if not candidates:
        listing = "\n".join(str(path.relative_to(work)) for path in work.rglob("*"))
        raise SystemExit(f"No ONNX file after export. Directory:\n{listing}")
    return candidates[0]


def quantize(source: Path, browser: Path) -> tuple[str, str]:
    """Prefer a q4f16 file. Fall back to dynamic uint8, which Transformers.js loads as q8."""
    onnx_dir = browser / "onnx"
    onnx_dir.mkdir(parents=True, exist_ok=True)
    q4_path = onnx_dir / "model_q4f16.onnx"
    try:
        from onnxruntime.quantization.matmul_4bits_quantizer import MatMul4BitsQuantizer

        quantizer = MatMul4BitsQuantizer(model_or_path=str(source), block_size=32, is_symmetric=True)
        quantizer.process()
        quantizer.model.save_model_to_file(str(q4_path))
        if q4_path.exists() and q4_path.stat().st_size > 1_000_000:
            return "q4f16", "model_q4f16.onnx"
    except Exception as error:  # noqa: BLE001 — the API differs across onnxruntime builds
        print(f"q4f16 quantization unavailable ({error}). Falling back to uint8.")

    from onnxruntime.quantization import QuantType, quantize_dynamic

    q8_path = onnx_dir / "model_quantized.onnx"
    quantize_dynamic(str(source), str(q8_path), weight_type=QuantType.QUInt8)
    return "q8", "model_quantized.onnx"


def main() -> None:
    parser = argparse.ArgumentParser(description="Merge LoRA and export ONNX for the browser.")
    parser.add_argument("--adapter", type=Path, default=ROOT / "outputs" / "lora")
    parser.add_argument("--merged", type=Path, default=ROOT / "outputs" / "merged")
    parser.add_argument("--browser", type=Path, default=ROOT / "outputs" / "browser")
    parser.add_argument("--keep-merged", action="store_true")
    args = parser.parse_args()
    if not args.adapter.exists():
        raise SystemExit(f"Missing adapter at {args.adapter}")

    import torch
    from peft import PeftModel
    from transformers import AutoModelForCausalLM, AutoTokenizer

    tokenizer = AutoTokenizer.from_pretrained(args.adapter)
    base = AutoModelForCausalLM.from_pretrained(BASE_MODEL, torch_dtype=torch.float16, device_map="cpu")
    model = PeftModel.from_pretrained(base, args.adapter)
    merged = model.merge_and_unload()
    args.merged.mkdir(parents=True, exist_ok=True)
    merged.save_pretrained(args.merged, safe_serialization=True)
    tokenizer.save_pretrained(args.merged)

    work = ROOT / "outputs" / "onnx-work"
    if work.exists():
        shutil.rmtree(work)
    export_onnx(args.merged, work)
    if args.browser.exists():
        shutil.rmtree(args.browser)
    dtype, filename = quantize(find_onnx(work), args.browser)
    for name in ("config.json", "generation_config.json", "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json"):
        source = args.merged / name
        if source.exists():
            shutil.copy2(source, args.browser / name)
    shadow = {
        "label": "Shadow Qwen2.5-0.5B",
        "dtype": dtype,
        "device": "webgpu",
        "parameters": "0.5B",
        "onnx": f"onnx/{filename}",
    }
    (args.browser / "shadow.json").write_text(json.dumps(shadow, indent=2) + "\n", encoding="utf-8")
    print(f"Browser model: {args.browser} ({dtype}, {filename})")
    print("Copy it into the app with:")
    print("  rm -rf public/models/finetuned && mkdir -p public/models/finetuned")
    print(f"  cp -a {args.browser}/. public/models/finetuned/")
    print('Then set ACTIVE_MODEL to "finetuned" in src/config.ts and rebuild.')
    if not args.keep_merged:
        shutil.rmtree(args.merged, ignore_errors=True)
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
