"""Build the supervised-fine-tune mix: open smol-smoltalk plus the Shadow persona set."""

from __future__ import annotations

import argparse
import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from config import DATASET_ID, DATASET_SPLIT, MAX_ASSISTANT_CHARS, MAX_GENERAL, PERSONA_REPEAT, SEED  # noqa: E402
from data.persona import PROMPT, TRAIN  # noqa: E402


def normalize_messages(messages: list[dict], prompt: str = PROMPT, min_assistant: int = 8) -> list[dict] | None:
    """Put every kept chat under the Shadow system prompt and reject long answers.

    Long answers were truncated mid-sentence in the first run, which removed
    the stop token. Rows that still do not fit in the token budget are dropped
    later by masking.supervised_tokens.
    """
    cleaned = []
    for message in messages:
        role = message.get("role")
        content = str(message.get("content") or "").strip()
        if role not in {"system", "user", "assistant"} or not content:
            continue
        cleaned.append({"role": role, "content": content})
    if not cleaned or not any(message["role"] == "user" for message in cleaned):
        return None
    assistants = [message["content"] for message in cleaned if message["role"] == "assistant"]
    if not assistants:
        return None
    assistant_chars = sum(len(text) for text in assistants)
    if assistant_chars < min_assistant or assistant_chars > MAX_ASSISTANT_CHARS:
        return None
    if cleaned[0]["role"] == "system":
        cleaned[0]["content"] = prompt
    else:
        cleaned.insert(0, {"role": "system", "content": prompt})
    return cleaned


def persona_rows(repeat: int) -> list[dict]:
    rows = []
    for _ in range(repeat):
        for user, assistant in TRAIN:
            messages = normalize_messages(
                [
                    {"role": "system", "content": PROMPT},
                    {"role": "user", "content": user},
                    {"role": "assistant", "content": assistant},
                ],
                min_assistant=1,
            )
            if messages is None:
                raise SystemExit(f"Persona row does not fit the length cap: {user}")
            rows.append({"messages": messages, "source": "shadow-persona"})
    return rows


def general_rows(limit: int) -> list[dict]:
    from datasets import load_dataset

    stream = load_dataset(DATASET_ID, split=DATASET_SPLIT, streaming=True)
    stream = stream.shuffle(seed=SEED, buffer_size=10_000)
    rows = []
    seen = 0
    for example in stream:
        seen += 1
        messages = normalize_messages(example.get("messages") or [])
        if messages is None:
            continue
        rows.append({"messages": messages, "source": example.get("source") or "smol-smoltalk"})
        if len(rows) >= limit:
            break
        if seen >= limit * 40:
            break
    if len(rows) < limit:
        raise SystemExit(f"Only collected {len(rows)} general rows from {DATASET_ID}; wanted {limit}.")
    print(f"Scanned {seen} general rows, kept {len(rows)} short ones.")
    return rows


def main() -> None:
    parser = argparse.ArgumentParser(description="Write training/data/processed/train.jsonl")
    parser.add_argument("--max-general", type=int, default=MAX_GENERAL)
    parser.add_argument("--persona-repeat", type=int, default=PERSONA_REPEAT)
    parser.add_argument("--local-only", action="store_true", help="Skip the Hugging Face dataset and keep the persona rows.")
    parser.add_argument("--output", type=Path, default=ROOT / "data" / "processed" / "train.jsonl")
    args = parser.parse_args()

    rows = persona_rows(args.persona_repeat)
    if not args.local_only:
        rows.extend(general_rows(args.max_general))
    random.Random(SEED).shuffle(rows)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("w", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
    print(f"Wrote {len(rows)} rows to {args.output}")


if __name__ == "__main__":
    main()
