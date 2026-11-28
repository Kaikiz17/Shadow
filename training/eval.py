"""Compare the base model with the Shadow adapter on held-out prompts."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from config import BASE_MODEL, SEED  # noqa: E402
from data.persona import KNOWLEDGE_EVAL, PERSONA_EVAL, PROMPT  # noqa: E402
from score import mean, score_knowledge, score_persona, should_switch  # noqa: E402


def summarize(name: str, persona_rows: list[dict], knowledge_rows: list[dict]) -> dict:
    persona_scores = [row["score"] for row in persona_rows]
    knowledge_scores = [row["score"] for row in knowledge_rows]
    summary = {
        "model": name,
        "persona": mean(persona_scores),
        "knowledge": mean(knowledge_scores),
        "n_persona": len(persona_rows),
        "n_knowledge": len(knowledge_rows),
    }
    print(
        f"{name}: persona {summary['persona']:.3f}  knowledge {summary['knowledge']:.3f}  "
        f"(n={summary['n_persona']}/{summary['n_knowledge']})"
    )
    return summary


def generate_all(model, tokenizer, items: list[dict], max_new_tokens: int) -> list[str]:
    import torch

    texts = []
    for item in items:
        messages = [
            {"role": "system", "content": PROMPT},
            {"role": "user", "content": item["user"]},
        ]
        prompt = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
        inputs = tokenizer(prompt, return_tensors="pt").to(model.device)
        stop_id = tokenizer.convert_tokens_to_ids("<|im_end|>")
        with torch.inference_mode():
            output = model.generate(
                **inputs,
                max_new_tokens=max_new_tokens,
                do_sample=False,
                eos_token_id=stop_id,
                pad_token_id=stop_id,
            )
        new_tokens = output[0, inputs["input_ids"].shape[1] :]
        texts.append(tokenizer.decode(new_tokens, skip_special_tokens=True).strip())
    return texts


def score_split(items: list[dict], replies: list[str], kind: str) -> list[dict]:
    rows = []
    for item, reply in zip(items, replies, strict=True):
        if kind == "persona":
            scored = score_persona(item, reply)
            score = scored["score"]
            checks = scored["checks"]
        else:
            score = score_knowledge(item, reply)
            checks = {"contains": score == 1.0}
        rows.append({"user": item["user"], "reply": reply, "score": score, "checks": checks})
    return rows


def run_model(name: str, model, tokenizer, max_new_tokens: int) -> dict:
    persona_replies = generate_all(model, tokenizer, PERSONA_EVAL, max_new_tokens)
    knowledge_replies = generate_all(model, tokenizer, KNOWLEDGE_EVAL, max_new_tokens)
    persona_rows = score_split(PERSONA_EVAL, persona_replies, "persona")
    knowledge_rows = score_split(KNOWLEDGE_EVAL, knowledge_replies, "knowledge")
    summary = summarize(name, persona_rows, knowledge_rows)
    summary["persona_items"] = persona_rows
    summary["knowledge_items"] = knowledge_rows
    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description="Held-out base vs fine-tuned eval.")
    parser.add_argument("--self-test", action="store_true", help="Check the scorer without loading a model.")
    parser.add_argument("--adapter", type=Path, default=ROOT / "outputs" / "lora")
    parser.add_argument("--output", type=Path, default=ROOT / "outputs" / "eval_results.json")
    parser.add_argument("--max-new-tokens", type=int, default=64)
    args = parser.parse_args()
    if args.self_test:
        import runpy

        runpy.run_path(str(ROOT / "tests" / "test_training.py"), run_name="__main__")
        return

    import torch
    from peft import PeftModel
    from transformers import AutoModelForCausalLM, AutoTokenizer

    tokenizer = AutoTokenizer.from_pretrained(BASE_MODEL)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token
    dtype = torch.bfloat16 if torch.cuda.is_available() and torch.cuda.is_bf16_supported() else torch.float16

    base = AutoModelForCausalLM.from_pretrained(BASE_MODEL, torch_dtype=dtype, device_map="auto")
    base_summary = run_model("base", base, tokenizer, args.max_new_tokens)
    del base
    if torch.cuda.is_available():
        torch.cuda.empty_cache()

    if not args.adapter.exists():
        raise SystemExit(f"Missing adapter at {args.adapter}. Train first, or pass --self-test.")
    tuned_base = AutoModelForCausalLM.from_pretrained(BASE_MODEL, torch_dtype=dtype, device_map="auto")
    tuned = PeftModel.from_pretrained(tuned_base, args.adapter)
    tuned_summary = run_model("finetuned", tuned, tokenizer, args.max_new_tokens)

    switch, reason = should_switch(
        base_summary["persona"],
        base_summary["knowledge"],
        tuned_summary["persona"],
        tuned_summary["knowledge"],
    )
    payload = {
        "seed": SEED,
        "base": base_summary,
        "finetuned": tuned_summary,
        "switch": switch,
        "reason": reason,
        "n_persona": base_summary["n_persona"],
        "n_knowledge": base_summary["n_knowledge"],
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    decision_path = args.output.parent / "decision.json"
    decision_path.write_text(
        json.dumps({"switch": switch, "reason": reason}, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"decision: {'switch' if switch else 'keep base'} ({reason})")
    markdown = [
        "| Metric | Base | Fine-tuned |",
        "| --- | --- | --- |",
        f"| Persona adherence | {base_summary['persona']:.3f} | {tuned_summary['persona']:.3f} |",
        f"| Knowledge contains-gold | {base_summary['knowledge']:.3f} | {tuned_summary['knowledge']:.3f} |",
        f"| Switch to fine-tune | {switch} | {reason} |",
        "",
    ]
    md_path = args.output.with_suffix(".md")
    md_path.write_text("\n".join(markdown), encoding="utf-8")
    print(f"Wrote {args.output}")


if __name__ == "__main__":
    main()
