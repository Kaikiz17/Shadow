"""Label assistant tokens, including the stop token, and drop truncated chats.

The first Vast run truncated at 768 tokens. Most smol-smoltalk rows are longer
than that, so the loss never saw <|im_end|> and the model learned to keep
talking. A row is trainable only when the whole chat fits and an assistant
turn still contains the stop token.
"""

from __future__ import annotations

from spans import assistant_char_spans

IM_END = "<|im_end|>"


def label_ids(
    input_ids: list[int],
    offsets: list[tuple[int, int]],
    spans: list[tuple[int, int]],
    im_end_id: int | None,
) -> list[int]:
    labels: list[int] = []
    for token_id, (start, end) in zip(input_ids, offsets, strict=True):
        # Fast tokenizers sometimes give special tokens a (0, 0) offset.
        # If the previous token was an assistant token, this stop token is too.
        if im_end_id is not None and token_id == im_end_id and labels and labels[-1] != -100:
            labels.append(token_id)
            continue
        if end <= start or not spans or not overlaps(start, end, spans):
            labels.append(-100)
        else:
            labels.append(token_id)
    return labels


def overlaps(start: int, end: int, spans: list[tuple[int, int]]) -> bool:
    return any(not (end <= span_start or start >= span_end) for span_start, span_end in spans)


def supervised_tokens(tokenizer, messages: list[dict], max_seq: int) -> tuple[list[int], list[int]] | None:
    """Return (input_ids, labels) or None when the chat must not be trained."""
    text = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=False)
    try:
        encoded = tokenizer(text, add_special_tokens=False, return_offsets_mapping=True)
    except Exception:
        return None
    ids = [int(token) for token in encoded["input_ids"]]
    if not ids or len(ids) > max_seq:
        return None
    offsets = [(int(start), int(end)) for start, end in encoded["offset_mapping"]]
    if len(offsets) != len(ids):
        return None
    spans = assistant_char_spans(text)
    if not spans:
        return None
    im_end_id = tokenizer.convert_tokens_to_ids(IM_END)
    if not isinstance(im_end_id, int) or im_end_id < 0:
        return None
    labels = label_ids(ids, offsets, spans, im_end_id)
    if im_end_id not in labels:
        return None
    if not any(label != -100 for label in labels):
        return None
    return ids, labels
