// Réponse d'un modèle mise en forme : titres, listes, tableaux, blocs de code, gras, italique,
// liens. Rien n'est injecté en HTML : ce qui n'est pas reconnu reste du texte.

import { Fragment, type ReactNode } from "react";

const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*|__[^_]+__)|(\*[^*\s][^*]*\*)|\[([^\]]+)\]\(([^)\s]+)\)/g;

function inline(text: string, onLink?: (hash: string) => void): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const found of text.matchAll(INLINE)) {
    if (found.index > last) out.push(text.slice(last, found.index));
    last = found.index + found[0].length;
    const key = found.index;
    const [whole, code, bold, italic, label, target] = found;
    if (code) out.push(<code key={key}>{code.slice(1, -1)}</code>);
    else if (bold) out.push(<strong key={key}>{inline(bold.slice(2, -2), onLink)}</strong>);
    else if (italic) out.push(<em key={key}>{inline(italic.slice(1, -1), onLink)}</em>);
    else if (target.startsWith("#/")) {
      out.push(
        <a
          key={key}
          href={target}
          onClick={(event) => {
            if (!onLink) return;
            event.preventDefault();
            onLink(target);
          }}
        >
          {label}
        </a>,
      );
    } else if (/^https?:\/\//.test(target)) {
      out.push(
        <a key={key} href={target} target="_blank" rel="noopener noreferrer">
          {label}
        </a>,
      );
    } else out.push(whole); // « javascript: » et le reste : du texte
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

type Block =
  | { kind: "text"; lines: string[] }
  | { kind: "title"; text: string }
  | { kind: "list"; ordered: boolean; start: number; items: string[] }
  | { kind: "code"; lines: string[] }
  | { kind: "quote"; lines: string[] }
  | { kind: "table"; head: string[]; rows: string[][] };

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());
const RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const ITEM = /^\s*(?:([-*•])|(\d+)[.)])\s+(.*)$/;

export function blocksOf(text: string): Block[] {
  const lines = text.replace(/\r/g, "").split("\n");
  const out: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const last = out.at(-1);
    if (/^\s*```/.test(line)) {
      const code: string[] = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      out.push({ kind: "code", lines: code });
      continue;
    }
    const title = /^\s*#{1,6}\s+(.*)$/.exec(line);
    if (title) {
      out.push({ kind: "title", text: title[1].replace(/\s#+$/, "") });
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && lines[i + 1].includes("|") && RULE.test(lines[i + 1])) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 1;
      while (i + 1 < lines.length && lines[i + 1].includes("|")) rows.push(cells(lines[++i]));
      out.push({ kind: "table", head, rows });
      continue;
    }
    if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) {
      out.push({ kind: "text", lines: [] });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      const ordered = item[2] !== undefined;
      if (last?.kind === "list" && last.ordered === ordered) last.items.push(item[3]);
      else out.push({ kind: "list", ordered, start: ordered ? Number(item[2]) : 1, items: [item[3]] });
      continue;
    }
    if (!line.trim()) {
      if (last?.kind === "text" || last?.kind === "quote") out.push({ kind: "text", lines: [] });
      continue;
    }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      if (last?.kind === "quote") last.lines.push(quote[1]);
      else out.push({ kind: "quote", lines: [quote[1]] });
      continue;
    }
    // La suite d'une puce, en retrait, lui appartient.
    if (last?.kind === "list" && /^\s{2,}\S/.test(line)) last.items[last.items.length - 1] += ` ${line.trim()}`;
    else if (last?.kind === "text") last.lines.push(line);
    else out.push({ kind: "text", lines: [line] });
  }
  return out.filter((block) => block.kind !== "text" || block.lines.length > 0);
}

const numeric = (cell: string) => /^[−–+-]?\s*[\d\s.,]+\s*(kWh|kW|W|Wh|%|€|h|min|°C|g|kg)?$/.test(cell.replace(/\*/g, "").replace(/[\u00a0\u202f]/g, " "));

export default function Markdown({ text, onLink }: { text: string; onLink?: (hash: string) => void }) {
  const lines = (all: string[]) =>
    all.map((line, index) => (
      <Fragment key={index}>
        {index > 0 && <br />}
        {inline(line, onLink)}
      </Fragment>
    ));
  return (
    <>
      {blocksOf(text).map((block, index) => {
        switch (block.kind) {
          case "text":
            return <p key={index}>{lines(block.lines)}</p>;
          case "quote":
            return <blockquote key={index}>{lines(block.lines)}</blockquote>;
          case "title":
            return <h4 key={index}>{inline(block.text, onLink)}</h4>;
          case "code":
            return (
              <pre key={index}>
                <code>{block.lines.join("\n")}</code>
              </pre>
            );
          case "list": {
            const items = block.items.map((item, i) => <li key={i}>{inline(item, onLink)}</li>);
            return block.ordered ? (
              <ol key={index} start={block.start}>
                {items}
              </ol>
            ) : (
              <ul key={index}>{items}</ul>
            );
          }
          case "table": {
            // Une colonne s'aligne d'un bloc : à droite si toutes ses valeurs sont des nombres.
            const right = block.head.map((_, i) => (block.rows.length > 0 && block.rows.every((row) => numeric(row[i] ?? ""))) || undefined);
            return (
              <div key={index} className="nx-ask-table" role="group" tabIndex={0}>
                <table>
                  <thead>
                    <tr>
                      {block.head.map((cell, i) => (
                        <th key={i} scope="col" data-number={right[i]}>
                          {inline(cell, onLink)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, r) => (
                      <tr key={r}>
                        {block.head.map((_, i) => (
                          <td key={i} data-number={right[i]}>
                            {inline(row[i] ?? "", onLink)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          }
        }
      })}
    </>
  );
}
