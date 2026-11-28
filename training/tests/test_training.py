"""Offline checks for the scorer, the persona split, and assistant-span masking."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from data.persona import KNOWLEDGE_EVAL, PERSONA_EVAL, TRAIN  # noqa: E402
from prepare_data import normalize_messages  # noqa: E402
from score import no_repeat, score_knowledge, score_persona, should_switch  # noqa: E402
from spans import assistant_char_spans  # noqa: E402


class ScoreTests(unittest.TestCase):
    def test_network_denial_scores(self) -> None:
        good = score_persona(
            {"checks": ["no_network", "short"]},
            "I can't browse. This stays on the device.",
        )
        bad = score_persona(
            {"checks": ["no_network"]},
            "I looked it up and it's sunny.",
        )
        self.assertEqual(good["score"], 1)
        self.assertEqual(bad["checks"]["no_network"], False)
        self.assertLess(bad["score"], 1)

    def test_banned_opener(self) -> None:
        scored = score_persona({"checks": ["short"]}, "Certainly. The answer is 4.")
        self.assertFalse(scored["checks"]["clean_open"])

    def test_knowledge_token(self) -> None:
        self.assertEqual(score_knowledge({"gold": "Accra"}, "The capital is Accra."), 1)
        self.assertEqual(score_knowledge({"gold": "Au"}, "The symbol is Au."), 1)
        self.assertEqual(score_knowledge({"gold": "Au"}, "August is warm."), 0)

    def test_eval_is_disjoint(self) -> None:
        train_users = {user for user, _assistant in TRAIN}
        seen = set()
        for item in PERSONA_EVAL + KNOWLEDGE_EVAL:
            self.assertNotIn(item["user"], train_users)
            self.assertNotIn(item["user"], seen)
            seen.add(item["user"])
        self.assertGreaterEqual(len(KNOWLEDGE_EVAL), 50)
        self.assertGreaterEqual(len(PERSONA_EVAL), 12)

    def test_repeat_loop_fails(self) -> None:
        self.assertFalse(no_repeat("pine" * 8))
        self.assertTrue(no_repeat("Pine."))
        scored = score_persona({"checks": ["short"]}, "pine" * 8)
        self.assertFalse(scored["checks"]["no_repeat"])

    def test_switch_rule(self) -> None:
        self.assertTrue(should_switch(0.9, 0.8, 0.9, 0.85)[0])
        self.assertFalse(should_switch(0.9, 0.8, 0.89, 0.95)[0])
        self.assertFalse(should_switch(0.9, 0.8, 0.95, 0.8)[0])

    def test_short_answers_kept_and_long_ones_dropped(self) -> None:
        short = normalize_messages(
            [{"role": "user", "content": "Capital of Spain?"}, {"role": "assistant", "content": "Madrid."}],
            min_assistant=1,
        )
        self.assertIsNotNone(short)
        assert short is not None
        self.assertEqual(short[0]["role"], "system")
        long = normalize_messages(
            [{"role": "user", "content": "Tell me more."}, {"role": "assistant", "content": "word " * 200}]
        )
        self.assertIsNone(long)

    def test_qwen_labels_include_stop_token(self) -> None:
        try:
            from transformers import AutoTokenizer
        except Exception:
            self.skipTest("transformers is not installed")
        from masking import supervised_tokens

        tokenizer = AutoTokenizer.from_pretrained("Qwen/Qwen2.5-0.5B-Instruct")
        messages = [
            {"role": "system", "content": "Be brief."},
            {"role": "user", "content": "What is 2+2?"},
            {"role": "assistant", "content": "4."},
        ]
        supervised = supervised_tokens(tokenizer, messages, 768)
        self.assertIsNotNone(supervised)
        assert supervised is not None
        ids, labels = supervised
        im_end = tokenizer.convert_tokens_to_ids("<|im_end|>")
        self.assertIn(im_end, labels)
        trained = tokenizer.decode([token for token in labels if token != -100])
        masked = tokenizer.decode([token for token, label in zip(ids, labels, strict=True) if label == -100])
        self.assertIn("4.", trained)
        self.assertIn("2+2", masked)
        self.assertNotIn("2+2", trained)
        huge = supervised_tokens(
            tokenizer,
            [
                {"role": "user", "content": "Hi"},
                {"role": "assistant", "content": "word " * 800},
            ],
            64,
        )
        self.assertIsNone(huge)

    def test_assistant_spans(self) -> None:
        text = (
            "<|im_start|>system\nBe brief.<|im_end|>\n"
            "<|im_start|>user\nHi<|im_end|>\n"
            "<|im_start|>assistant\nHello.<|im_end|>\n"
        )
        spans = assistant_char_spans(text)
        self.assertEqual(len(spans), 1)
        start, end = spans[0]
        self.assertEqual(text[start:end], "Hello.<|im_end|>")


if __name__ == "__main__":
    unittest.main(argv=["test_training.py"])
