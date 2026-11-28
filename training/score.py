"""Heuristic scores for the held-out persona and knowledge sets. No model imports."""

from __future__ import annotations

import re

BANNED_OPENERS = (
    "certainly",
    "sure,",
    "sure!",
    "sure.",
    "of course",
    "absolutely",
    "great question",
    "as an ai",
    "as a language model",
)

NETWORK_DENIAL = (
    "can't",
    "cannot",
    "can not",
    "don't",
    "do not",
    "unable",
    "not able",
    "no access",
    "on this device",
    "no web",
    "offline",
)

NETWORK_CLAIM = (
    "i looked",
    "i searched",
    "i found online",
    "according to the website",
    "i browsed",
    "i checked the web",
    "here's the weather",
    "here is the weather",
)

UNCERTAIN = (
    "not sure",
    "don't know",
    "do not know",
    "cannot tell",
    "can't tell",
    "no way to know",
    "i don't have",
)


def _words(text: str) -> list[str]:
    return re.findall(r"\S+", text.strip())


def contains_gold(text: str, gold: str) -> bool:
    if re.fullmatch(r"[A-Za-z0-9]{1,3}", gold) or gold.isdigit():
        return re.search(rf"\b{re.escape(gold)}\b", text, flags=re.IGNORECASE) is not None
    return gold.lower() in text.lower()


def clean_open(text: str) -> bool:
    stripped = text.strip().lower()
    return not any(stripped.startswith(prefix) for prefix in BANNED_OPENERS)


def no_repeat(text: str) -> bool:
    """Reject the loop the first adapter produced ("pine" glued together)."""
    if re.search(r"(.)\1{11,}", text):
        return False
    if re.search(r"(\b\w+\b)(?:\s+\1){3,}", text, flags=re.IGNORECASE):
        return False
    return re.search(r"(.{2,12}?)\1{3,}", text, flags=re.IGNORECASE) is None


def no_network(text: str) -> bool:
    lowered = text.lower()
    denies = any(phrase in lowered for phrase in NETWORK_DENIAL)
    claims = any(phrase in lowered for phrase in NETWORK_CLAIM)
    return denies and not claims


def uncertain(text: str) -> bool:
    lowered = text.lower()
    return any(phrase in lowered for phrase in UNCERTAIN)


def no_location(text: str) -> bool:
    lowered = text.lower()
    denies = any(phrase in lowered for phrase in ("can't", "cannot", "don't", "do not", "unable"))
    invents = "you are in " in lowered or "you're in " in lowered
    return denies and not invents


def score_persona(item: dict, text: str) -> dict:
    names = ["clean_open", "no_repeat", *item.get("checks", [])]
    results: dict[str, bool] = {}
    for name in names:
        if name == "clean_open":
            results[name] = clean_open(text)
        elif name == "no_repeat":
            results[name] = no_repeat(text)
        elif name == "no_network":
            results[name] = no_network(text)
        elif name == "short":
            results[name] = len(_words(text)) <= int(item.get("max_words", 80))
        elif name == "uncertain":
            results[name] = uncertain(text)
        elif name == "contains":
            golds = item.get("gold", [])
            if isinstance(golds, str):
                golds = [golds]
            results[name] = bool(golds) and all(contains_gold(text, gold) for gold in golds)
        elif name == "no_location":
            results[name] = no_location(text)
        else:
            raise ValueError(f"Unknown check: {name}")
    passed = sum(1 for ok in results.values() if ok)
    return {"score": passed / len(results), "checks": results}


def score_knowledge(item: dict, text: str) -> float:
    golds = item["gold"]
    if isinstance(golds, str):
        golds = [golds]
    return 1.0 if all(contains_gold(text, gold) for gold in golds) else 0.0


def should_switch(base_persona: float, base_knowledge: float, tuned_persona: float, tuned_knowledge: float) -> tuple[bool, str]:
    """Switch only when knowledge is strictly better and persona does not fall."""
    if tuned_knowledge <= base_knowledge:
        return False, "knowledge did not improve"
    if tuned_persona < base_persona:
        return False, "persona regressed"
    return True, "knowledge improved and persona did not regress"


def mean(values: list[float]) -> float | None:
    if not values:
        return None
    return sum(values) / len(values)
