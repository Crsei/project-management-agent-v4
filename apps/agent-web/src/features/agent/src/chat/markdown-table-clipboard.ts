import type { MarkdownTableData } from "./markdown-rich-policy";

const CLIPBOARD_HTML_PREFIX = '<meta charset="utf-8">';

export type TableClipboardOutcome = "rich" | "plain" | "failed";

export interface RenderedTable {
  outerHTML: string;
}

export interface TableClipboardContent {
  /** Self-contained HTML fragment, prefixed with a UTF-8 charset declaration. */
  html: string;
  /** Tab-separated rows used for plain-text targets and as the non-rich fallback. */
  text: string;
}

export interface TableClipboardWriter {
  write?: (items: ClipboardItem[]) => Promise<void>;
  writeText?: (text: string) => Promise<void>;
}

export type TableClipboardItemFactory = (items: Record<string, Blob>) => ClipboardItem;

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escape every character that could break out of an HTML text node, then keep line breaks visible. */
function escapeHtmlCell(value: string): string {
  return value
    .replace(/[&<>"']/g, character => HTML_ESCAPES[character] ?? character)
    .replace(/\r\n|\r|\n/g, "<br>");
}

/** Build an escaped `<table>` from parsed markdown data when no rendered table exists. */
export function markdownTableHtml({ headers, rows }: MarkdownTableData): string {
  const head = headers.length > 0
    ? `<thead><tr>${headers.map(cell => `<th>${escapeHtmlCell(cell)}</th>`).join("")}</tr></thead>`
    : "";
  const body = rows.length > 0
    ? `<tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${escapeHtmlCell(cell)}</td>`).join("")}</tr>`).join("")}</tbody>`
    : "";
  return `<table>${head}${body}</table>`;
}

export function markdownTablePlainText({ headers, rows }: MarkdownTableData): string {
  return [headers, ...rows]
    .map(row => row.map(cell => cell.replace(/\r\n|\r|\n|\t/g, " ")).join("\t"))
    .join("\n");
}

/**
 * Prefer the live rendered table so links and inline markup survive; fall back to
 * an escaped table built from the parsed markdown data.
 */
export function tableClipboardContent(table: RenderedTable | null | undefined, data: MarkdownTableData): TableClipboardContent {
  const rendered = table?.outerHTML?.trim();
  const tableHtml = rendered && /^<table[\s>]/i.test(rendered) ? rendered : markdownTableHtml(data);
  return { html: `${CLIPBOARD_HTML_PREFIX}${tableHtml}`, text: markdownTablePlainText(data) };
}

/** Two Blob payloads for `ClipboardItem`; `text/html` carries the charset prefix. */
export function tableClipboardPayload(content: TableClipboardContent): { "text/html": Blob; "text/plain": Blob } {
  return {
    "text/html": new Blob([content.html], { type: "text/html" }),
    "text/plain": new Blob([content.text], { type: "text/plain" }),
  };
}

/**
 * Write rich HTML plus plain text, degrading to plain text when `ClipboardItem`
 * or `clipboard.write` is unavailable. Returns how the copy actually happened.
 */
export async function writeTableClipboard(
  content: TableClipboardContent,
  clipboard: TableClipboardWriter | undefined = typeof navigator === "undefined" ? undefined : navigator.clipboard,
  itemFactory: TableClipboardItemFactory | undefined = typeof ClipboardItem === "undefined"
    ? undefined
    : items => new ClipboardItem(items),
): Promise<TableClipboardOutcome> {
  if (!clipboard) return "failed";
  if (clipboard.write && itemFactory) {
    try {
      await clipboard.write([itemFactory(tableClipboardPayload(content))]);
      return "rich";
    } catch {
      // Fall through to the plain-text path instead of reporting a failure.
    }
  }
  if (!clipboard.writeText) return "failed";
  try {
    await clipboard.writeText(content.text);
    return "plain";
  } catch {
    return "failed";
  }
}
