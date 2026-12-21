import type { ReactNode } from 'react';

/** Renders the small Markdown subset the notice drafts use (headings, paragraphs, numbered lists,
 *  **bold**, *italic*, `code`) as React elements, so draft text is never injected as HTML. */
function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  let last = 0; let m: RegExpExecArray | null; let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const k = `${key}-${i++}`;
    if (tok.startsWith('**')) out.push(<strong key={k}>{tok.slice(2, -2)}</strong>);
    else if (tok.startsWith('`')) out.push(<code key={k}>{tok.slice(1, -1)}</code>);
    else out.push(<em key={k}>{tok.slice(1, -1)}</em>);
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function NoticeText({ text, lang }: { text: string; lang: string }) {
  const blocks = text.replace(/\r\n/g, '\n').split(/\n{2,}/);
  return <div className="notice-text" lang={lang}>
    {blocks.map((b, i) => {
      const lines = b.split('\n').filter((l) => l.trim());
      if (!lines.length) return null;
      const h = /^(#{1,3})\s+(.*)$/.exec(lines[0]);
      if (h && lines.length === 1) {
        const level = h[1].length;
        return level === 1 ? <h3 key={i}>{inline(h[2], `h${i}`)}</h3> : <h4 key={i}>{inline(h[2], `h${i}`)}</h4>;
      }
      if (lines.every((l) => /^\d+\.\s/.test(l))) {
        return <ol key={i}>{lines.map((l, j) => <li key={j}>{inline(l.replace(/^\d+\.\s/, ''), `l${i}-${j}`)}</li>)}</ol>;
      }
      if (lines.every((l) => /^[-*]\s/.test(l))) {
        return <ul key={i}>{lines.map((l, j) => <li key={j}>{inline(l.replace(/^[-*]\s/, ''), `u${i}-${j}`)}</li>)}</ul>;
      }
      return <p key={i}>{lines.map((l, j) => <span key={j}>{j > 0 && <br />}{inline(l, `p${i}-${j}`)}</span>)}</p>;
    })}
  </div>;
}
