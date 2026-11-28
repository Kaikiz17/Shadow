import type { ReactNode } from "react";

/** Minimal, injection-safe Markdown for replies: code blocks, inline code, bold, italics, headings. Builds React nodes only. */
function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const k = `${key}-${i++}`;
    if (tok.startsWith("`")) out.push(<code key={k} className="rounded bg-ink-sunken px-1 py-0.5 font-mono text-[0.85em]">{tok.slice(1, -1)}</code>);
    else if (tok.startsWith("**")) out.push(<strong key={k} className="font-semibold">{tok.slice(2, -2)}</strong>);
    else out.push(<em key={k}>{tok.slice(1, -1)}</em>);
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ text }: { text: string }) {
  const parts = text.split(/```[a-zA-Z0-9_+-]*\n?/);
  return (
    <>
      {parts.map((part, idx) =>
        idx % 2 === 1 ? (
          <pre key={idx} className="my-2 overflow-x-auto rounded-lg border border-line bg-ink-sunken p-3 font-mono text-[13px] leading-5 whitespace-pre">
            {part.replace(/\n$/, "")}
          </pre>
        ) : (
          <span key={idx}>
            {part.split("\n").map((line, j, arr) => {
              const h = /^#{1,4}\s+(.*)$/.exec(line);
              const content = h ? <strong className="font-semibold">{inline(h[1], `${idx}-${j}`)}</strong> : inline(line, `${idx}-${j}`);
              return (
                <span key={j}>
                  {content}
                  {j < arr.length - 1 ? "\n" : null}
                </span>
              );
            })}
          </span>
        ),
      )}
    </>
  );
}
