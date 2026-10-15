// Safe tiny markdown renderer: builds React elements only, never injects HTML.
import type { ReactNode } from "react";

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0, m: RegExpExecArray | null, i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    out.push(t.startsWith("**")
      ? <strong key={`${key}-${i++}`}>{t.slice(2, -2)}</strong>
      : <code key={`${key}-${i++}`} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">{t.slice(1, -1)}</code>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ source }: { source: string }) {
  const lines = source.split(/\r?\n/);
  const at = (n: number) => lines[n] ?? "";
  const blocks: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = at(i);
    const k = `b${i}`;
    if (/^```/.test(line)) {
      const buf: string[] = []; i++;
      while (i < lines.length && !/^```/.test(at(i))) buf.push(at(i++));
      i++;
      blocks.push(<pre key={k} className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs">{buf.join("\n")}</pre>);
      continue;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      const cls = (h[1] ?? "").length === 1 ? "text-lg font-semibold mt-2" : (h[1] ?? "").length === 2 ? "text-base font-semibold mt-3" : "text-sm font-semibold mt-3";
      blocks.push(<p key={k} className={cls} role="heading" aria-level={(h[1] ?? "").length}>{inline(h[2] ?? "", k)}</p>);
      i++; continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: ReactNode[] = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(at(i))) {
        items.push(<li key={`l${i}`}>{inline(at(i).replace(/^\s*([-*]|\d+\.)\s+/, ""), `l${i}`)}</li>);
        i++;
      }
      blocks.push(ordered
        ? <ol key={k} className="ml-5 list-decimal space-y-1">{items}</ol>
        : <ul key={k} className="ml-5 list-disc space-y-1">{items}</ul>);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const buf: string[] = [];
    while (i < lines.length && at(i).trim() && !/^(#|```|\s*([-*]|\d+\.)\s)/.test(at(i))) buf.push(at(i++));
    blocks.push(<p key={k}>{inline(buf.join(" "), k)}</p>);
  }
  return <div className="space-y-2 text-sm leading-relaxed">{blocks}</div>;
}
