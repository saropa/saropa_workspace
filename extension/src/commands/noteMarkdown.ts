// Minimal Markdown to HTML conversion for the note preview/copy commands. Pure.
// Split out of noteCommands.ts, which re-exports markdownToHtml.

/** Escapes the three characters that would otherwise start markup. */
function escapeMd(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Escapes a double quote so a value can sit inside a double-quoted HTML attribute. */
function escapeAttr(s: string): string {
  return s.replace(/"/g, "&quot;");
}

/** Only these URL schemes become links or images; anything else (javascript:, data:, a bare path) stays text. */
const SAFE_URL = /^(?:https?:\/\/|mailto:)/i;

/**
 * Escapes a line, then turns inline Markdown into tags. Text is escaped for &, < and >
 * first, so user text cannot open a tag. Link and image targets are the one place text
 * lands inside an attribute, so they are limited to http, https and mailto URLs and have
 * double quotes escaped; a target with another scheme is left as plain text. Code spans
 * are set aside before emphasis so asterisks inside backticks stay literal, and their double
 * quotes are escaped so a span inside a link target or image text cannot leave the attribute.
 */
function inlineMarkup(line: string): string {
  // Code spans are lifted out first (NUL-delimited slots; any NUL in the text is dropped)
  // so link, bold and italic rules never rewrite what is inside backticks.
  const spans: string[] = [];
  // eslint-disable-next-line no-control-regex -- NUL is the slot delimiter, so any in the input is dropped
  let s = escapeMd(line.replace(/\u0000/g, "")).replace(/`([^`]+)`/g, (_m, code: string) => {
    // Quotes are escaped here because a span can land inside a link or image attribute.
    spans.push(code.replace(/"/g, "&quot;"));
    return `\u0000${spans.length - 1}\u0000`;
  });
  s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (m, alt: string, url: string) =>
    SAFE_URL.test(url) ? `<img src="${escapeAttr(url)}" alt="${escapeAttr(alt)}">` : m
  );
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (m, text: string, url: string) =>
    SAFE_URL.test(url) ? `<a href="${escapeAttr(url)}">${text}</a>` : m
  );
  s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/__(.+?)__/g, "<strong>$1</strong>");
  s = s.replace(/\*(.+?)\*/g, "<em>$1</em>");
  s = s.replace(/_(.+?)_/g, "<em>$1</em>");
  // eslint-disable-next-line no-control-regex -- NUL delimits the code-span slots restored here
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => `<code>${spans[Number(i)]}</code>`);
}

/** Which block (if any) the converter is currently inside. */
interface MdState {
  readonly out: string[];
  inCode: boolean;
  inList: "ul" | "ol" | null;
  inBlockquote: boolean;
}

function closeList(st: MdState): void {
  if (st.inList) {
    st.out.push(st.inList === "ul" ? "</ul>" : "</ol>");
    st.inList = null;
  }
}

function closeBlockquote(st: MdState): void {
  if (st.inBlockquote) {
    st.out.push("</blockquote>");
    st.inBlockquote = false;
  }
}

/** Handles a ``` fence line: opens or closes a code block. */
function convertFence(st: MdState): void {
  if (st.inCode) {
    st.out.push("</code></pre>");
    st.inCode = false;
    return;
  }
  closeList(st);
  closeBlockquote(st);
  st.out.push("<pre><code>");
  st.inCode = true;
}

/** Opens a list of `kind` (closing a different open list) and adds one item. */
function convertListItem(st: MdState, kind: "ul" | "ol", text: string): void {
  closeBlockquote(st);
  if (st.inList !== kind) {
    closeList(st);
    st.out.push(`<${kind}>`);
    st.inList = kind;
  }
  st.out.push(`<li>${inlineMarkup(text)}</li>`);
}

/**
 * Converts one line outside a code block. Block types are tried in a fixed
 * order (rule, heading, quote, bullet, number); anything else is a paragraph.
 */
function convertLine(st: MdState, line: string): void {
  if (/^---+$|^\*\*\*+$|^___+$/.test(line.trim())) {
    closeList(st);
    closeBlockquote(st);
    st.out.push("<hr>");
    return;
  }
  const headingMatch = line.match(/^(#{1,6})\s+(.*)/);
  if (headingMatch) {
    closeList(st);
    closeBlockquote(st);
    const level = headingMatch[1].length;
    st.out.push(`<h${level}>${inlineMarkup(headingMatch[2])}</h${level}>`);
    return;
  }
  const bqMatch = line.match(/^>\s?(.*)/);
  if (bqMatch) {
    closeList(st);
    if (!st.inBlockquote) {
      st.out.push("<blockquote>");
      st.inBlockquote = true;
    }
    st.out.push(`<p>${inlineMarkup(bqMatch[1])}</p>`);
    return;
  }
  const ulMatch = line.match(/^[\s]*[-*+]\s+(.*)/);
  if (ulMatch) {
    convertListItem(st, "ul", ulMatch[1]);
    return;
  }
  const olMatch = line.match(/^[\s]*\d+\.\s+(.*)/);
  if (olMatch) {
    convertListItem(st, "ol", olMatch[1]);
    return;
  }
  closeList(st);
  closeBlockquote(st);
  if (line.trim()) {
    st.out.push(`<p>${inlineMarkup(line)}</p>`);
  }
}

/**
 * Converts common Markdown constructs to HTML for rich-text clipboard paste.
 * Covers headings, bold, italic, inline code, code blocks, links, images,
 * unordered/ordered lists, blockquotes, horizontal rules, and paragraphs.
 * Not a full CommonMark parser — intentionally minimal with zero dependencies.
 */
export function markdownToHtml(md: string): string {
  const st: MdState = { out: [], inCode: false, inList: null, inBlockquote: false };
  for (const line of md.split(/\r?\n/)) {
    if (/^```/.test(line)) {
      convertFence(st);
    } else if (st.inCode) {
      st.out.push(escapeMd(line));
    } else {
      convertLine(st, line);
    }
  }
  if (st.inCode) { st.out.push("</code></pre>"); }
  closeList(st);
  closeBlockquote(st);
  return st.out.join("\n");
}
