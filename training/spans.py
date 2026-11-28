"""Character spans of assistant turns in a ChatML transcript."""

START = "<|im_start|>assistant\n"
END = "<|im_end|>"


def assistant_char_spans(text: str) -> list[tuple[int, int]]:
    """Return [start, end) spans covering assistant text plus the closing marker."""
    spans: list[tuple[int, int]] = []
    cursor = 0
    while True:
        start = text.find(START, cursor)
        if start < 0:
            break
        content = start + len(START)
        end = text.find(END, content)
        if end < 0:
            spans.append((content, len(text)))
            break
        spans.append((content, end + len(END)))
        cursor = end + len(END)
    return spans
