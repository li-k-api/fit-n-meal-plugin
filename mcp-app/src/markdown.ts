/**
 * Minimal, dependency-free Markdown renderer for saved insight cards.
 *
 * Security model: all source text is HTML-escaped BEFORE any allowlisted tag is emitted.
 * Only static tags produced by this module are ever returned, and link URLs are restricted
 * to http:// and https://.
 */
import { tr } from "./i18n";

function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderInline(raw: string): string {
  const codes: string[] = [];
  let text = esc(raw.replaceAll("\u0000", ""));

  // Protect inline code spans so emphasis/links inside backticks are not transformed.
  text = text.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    const idx = codes.length;
    codes.push(`<code>${code}</code>`);
    return `\u0000C${idx}\u0000`;
  });

  // Safe links (http/https only; text and URL are already HTML-escaped).
  text = text.replace(
    /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,
    (_m, label: string, url: string) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`,
  );

  // Bold: **text** or __text__ (word-bounded so snake_case identifiers stay untouched).
  text = text.replace(/\*\*([^\n]+?)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/(?<!\w)__([^\n]+?)__(?!\w)/g, "<strong>$1</strong>");

  // Italic: single *text* only (do not transform single _ so snake_case stays literal).
  text = text.replace(/(?<!\*)\*([^*\n]+?)\*(?!\*)/g, "<em>$1</em>");

  return text.replace(/\u0000C(\d+)\u0000/g, (_m, idx: string) => codes[Number(idx)] ?? "");
}

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === "\\" && s[i + 1] === "|") {
      cur += "|";
      i += 1;
    } else if (ch === "|") {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

type Align = "" | "left" | "center" | "right";

function parseTableSeparator(line: string): Align[] | null {
  if (!line.includes("|")) return null;
  const cells = splitTableRow(line);
  if (!cells.length) return null;
  const aligns: Align[] = [];
  for (const cell of cells) {
    if (!/^:?-{1,}:?$/.test(cell)) return null;
    if (cell.startsWith(":") && cell.endsWith(":")) aligns.push("center");
    else if (cell.endsWith(":")) aligns.push("right");
    else if (cell.startsWith(":")) aligns.push("left");
    else aligns.push("");
  }
  return aligns;
}

function alignAttr(align: Align | undefined): string {
  if (align === "center") return ' class="md-align-center"';
  if (align === "right") return ' class="md-align-right"';
  return "";
}

interface ListFrame {
  tag: "ul" | "ol";
  indent: number;
}

const LIST_ITEM_RE = /^(\s*)(?:([-*•])|(\d+)[.)])\s+(.+)$/;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/;
const HR_RE = /^(?:-\s*){3,}$|^(?:\*\s*){3,}$|^(?:_\s*){3,}$/;
const FENCE_RE = /^```/;
const QUOTE_RE = /^>\s?(.*)$/;

function renderList(lines: string[], startIdx: number): { html: string; nextIdx: number } {
  const stack: ListFrame[] = [];
  const out: string[] = [];
  let i = startIdx;

  while (i < lines.length) {
    const m = LIST_ITEM_RE.exec(lines[i]);
    if (!m) break;
    const indent = m[1].replaceAll("\t", "  ").length;
    const tag: "ul" | "ol" = m[3] ? "ol" : "ul";
    const content = renderInline(m[4]);

    if (!stack.length) {
      stack.push({ tag, indent });
      out.push(`<${tag}><li>${content}`);
    } else {
      let top = stack[stack.length - 1];
      if (indent > top.indent) {
        stack.push({ tag, indent });
        out.push(`<${tag}><li>${content}`);
      } else {
        while (stack.length > 1 && indent < top.indent) {
          out.push(`</li></${top.tag}>`);
          stack.pop();
          top = stack[stack.length - 1];
        }
        if (top.tag !== tag) {
          out.push(`</li></${top.tag}><${tag}><li>${content}`);
          stack[stack.length - 1] = { tag, indent: top.indent };
        } else {
          out.push(`</li><li>${content}`);
        }
      }
    }
    i += 1;
  }

  while (stack.length) {
    const frame = stack.pop()!;
    out.push(`</li></${frame.tag}>`);
  }
  return { html: out.join(""), nextIdx: i };
}

export function renderMarkdown(input: string): string {
  if (!input || !input.trim()) return "";
  const lines = input.replace(/\r\n?/g, "\n").split("\n");
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (FENCE_RE.test(trimmed)) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !FENCE_RE.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(`<pre><code>${esc(codeLines.join("\n").replaceAll("\u0000", ""))}</code></pre>`);
      continue;
    }

    // Heading (# / ## -> h4, ### -> h5, ####+ -> h6 under card h3)
    const hm = HEADING_RE.exec(trimmed);
    if (hm) {
      const level = hm[1].length;
      const tag = level <= 2 ? "h4" : level === 3 ? "h5" : "h6";
      blocks.push(`<${tag}>${renderInline(hm[2])}</${tag}>`);
      i += 1;
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(trimmed)) {
      blocks.push("<hr />");
      i += 1;
      continue;
    }

    // Blockquote
    if (QUOTE_RE.test(trimmed)) {
      const qLines: string[] = [];
      while (i < lines.length) {
        const qm = QUOTE_RE.exec(lines[i].trim());
        if (!qm) break;
        qLines.push(qm[1]);
        i += 1;
      }
      blocks.push(`<blockquote><p>${qLines.map((l) => renderInline(l)).join("<br />")}</p></blockquote>`);
      continue;
    }

    // GFM table (header + separator line + body rows)
    if (line.includes("|") && i + 1 < lines.length) {
      const aligns = parseTableSeparator(lines[i + 1]);
      if (aligns) {
        const headers = splitTableRow(line);
        const thead = headers
          .map((cell, col) => `<th scope="col"${alignAttr(aligns[col])}>${renderInline(cell)}</th>`)
          .join("");
        i += 2;
        const bodyRows: string[] = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
          const cells = splitTableRow(lines[i]);
          const row = headers
            .map((_h, col) => `<td${alignAttr(aligns[col])}>${renderInline(cells[col] ?? "")}</td>`)
            .join("");
          bodyRows.push(`<tr>${row}</tr>`);
          i += 1;
        }
        const label = esc(tr("표", "Table"));
        blocks.push(
          `<div class="table-scroll-wrap md-table-wrap" tabindex="0" role="region" aria-label="${label}">` +
            `<table class="md-table"><thead><tr>${thead}</tr></thead>` +
            `${bodyRows.length ? `<tbody>${bodyRows.join("")}</tbody>` : ""}</table></div>`,
        );
        continue;
      }
    }

    // Unordered / ordered list
    if (LIST_ITEM_RE.test(line)) {
      const list = renderList(lines, i);
      blocks.push(list.html);
      i = list.nextIdx;
      continue;
    }

    // Paragraph (join consecutive plain lines with <br />)
    const pLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrim = cur.trim();
      if (
        !curTrim ||
        FENCE_RE.test(curTrim) ||
        HEADING_RE.test(curTrim) ||
        HR_RE.test(curTrim) ||
        QUOTE_RE.test(curTrim) ||
        LIST_ITEM_RE.test(cur) ||
        (cur.includes("|") && i + 1 < lines.length && parseTableSeparator(lines[i + 1]) !== null)
      ) {
        break;
      }
      pLines.push(renderInline(curTrim));
      i += 1;
    }
    blocks.push(`<p>${pLines.join("<br />")}</p>`);
  }

  return blocks.join("\n");
}
