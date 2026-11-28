"""LoRA SFT for Shadow. Imports torch only when a real run starts."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from config import (  # noqa: E402
    BASE_MODEL,
    BATCH,
    EPOCHS,
    GRAD_ACCUM,
    LEARNING_RATE,
    LORA_ALPHA,
    LORA_DROPOUT,
    LORA_R,
    MAX_SEQ,
    SEED,
    TARGET_MODULES,
)
from masking import supervised_tokens  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="Fine-tune Qwen2.5-0.5B-Instruct with LoRA.")
    parser.add_argument("--dry-run", action="store_true", help="Print the recipe and exit without loading a model.")
    parser.add_argument("--data", type=Path, default=ROOT / "data" / "processed" / "train.jsonl")
    parser.add_argument("--output", type=Path, default=ROOT / "outputs" / "lora")
    parser.add_argument("--epochs", type=int, default=EPOCHS)
    parser.add_argument("--lr", type=float, default=LEARNING_RATE)
    parser.add_argument("--resume", action="store_true", help="Keep training the adapter already in --output.")
    args = parser.parse_args()
    steps_estimate = "about 3k short general rows plus the persona set, one epoch, attention-only LoRA"
    print(
        f"Shadow LoRA\n"
        f"  base: {BASE_MODEL}\n"
        f"  data: {args.data}\n"
        f"  output: {args.output}\n"
        f"  seq: {MAX_SEQ}  batch: {BATCH}  accum: {GRAD_ACCUM}  epochs: {args.epochs}  lr: {args.lr}  resume: {args.resume}\n"
        f"  lora r: {LORA_R} alpha: {LORA_ALPHA} dropout: {LORA_DROPOUT}\n"
        f"  steps: {steps_estimate}"
    )
    if args.dry_run:
        return
    if not args.data.exists():
        raise SystemExit(f"Missing {args.data}. Run prepare_data.py first.")
    train(args.data, args.output, epochs=args.epochs, learning_rate=args.lr, resume=args.resume)


def train(data_path: Path, output_dir: Path, epochs: int = EPOCHS, learning_rate: float = LEARNING_RATE, resume: bool = False) -> None:
    import json

    import torch
    from peft import LoraConfig, PeftModel, TaskType, get_peft_model
    from transformers import AutoModelForCausalLM, AutoTokenizer, Trainer, TrainingArguments

    rows = [json.loads(line) for line in data_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    tokenizer = AutoTokenizer.from_pretrained(BASE_MODEL, trust_remote_code=False)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    class Collator:
        def __call__(self, features: list[dict]) -> dict:
            width = max(len(feature["ids"]) for feature in features)
            pad_id = tokenizer.pad_token_id
            input_ids = []
            attention = []
            labels = []
            for feature in features:
                pad = width - len(feature["ids"])
                input_ids.append(feature["ids"] + [pad_id] * pad)
                attention.append([1] * len(feature["ids"]) + [0] * pad)
                labels.append(feature["labels"] + [-100] * pad)
            return {
                "input_ids": torch.tensor(input_ids),
                "attention_mask": torch.tensor(attention),
                "labels": torch.tensor(labels),
            }

    features = []
    dropped = 0
    for row in rows:
        supervised = supervised_tokens(tokenizer, row["messages"], MAX_SEQ)
        if supervised is None:
            dropped += 1
            continue
        ids, labels = supervised
        features.append({"ids": ids, "labels": labels})
    labeled = sum(1 for token in features[0]["labels"] if token != -100) if features else 0
    print(f"kept {len(features)} rows, dropped {dropped} that did not fit with a stop token")
    if features:
        print(f"first row trains {labeled} of {len(features[0]['ids'])} tokens")
    if len(features) < 500:
        raise SystemExit(f"Only {len(features)} trainable rows. Refusing to train on a tiny set.")

    dtype = torch.bfloat16 if torch.cuda.is_available() and torch.cuda.is_bf16_supported() else torch.float16
    model = AutoModelForCausalLM.from_pretrained(BASE_MODEL, torch_dtype=dtype, trust_remote_code=False)
    model.config.use_cache = False
    if hasattr(model, "enable_input_require_grads"):
        model.enable_input_require_grads()
    adapter = output_dir / "adapter_config.json"
    if resume and adapter.exists():
        print(f"Resuming adapter at {output_dir}")
        model = PeftModel.from_pretrained(model, output_dir, is_trainable=True)
    else:
        model = get_peft_model(
            model,
            LoraConfig(
                r=LORA_R,
                lora_alpha=LORA_ALPHA,
                lora_dropout=LORA_DROPOUT,
                bias="none",
                task_type=TaskType.CAUSAL_LM,
                target_modules=TARGET_MODULES,
            ),
        )
    model.print_trainable_parameters()
    use_bf16 = dtype == torch.bfloat16
    output_dir.mkdir(parents=True, exist_ok=True)
    trainer = Trainer(
        model=model,
        args=TrainingArguments(
            output_dir=str(output_dir),
            per_device_train_batch_size=BATCH,
            gradient_accumulation_steps=GRAD_ACCUM,
            num_train_epochs=epochs,
            learning_rate=learning_rate,
            lr_scheduler_type="cosine",
            warmup_ratio=0.03,
            logging_steps=10,
            save_strategy="epoch",
            bf16=use_bf16,
            fp16=not use_bf16,
            gradient_checkpointing=True,
            max_grad_norm=1.0,
            seed=SEED,
            report_to="none",
            remove_unused_columns=False,
        ),
        train_dataset=features,
        data_collator=Collator(),
    )
    trainer.train()
    trainer.save_model(str(output_dir))
    tokenizer.save_pretrained(output_dir)
    print(f"Saved adapter to {output_dir}")


if __name__ == "__main__":
    main()
