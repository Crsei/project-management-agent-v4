import assert from "node:assert/strict";
import test from "node:test";
import {
  markdownTableHtml,
  markdownTablePlainText,
  tableClipboardContent,
  tableClipboardPayload,
  writeTableClipboard,
} from "./markdown-table-clipboard.ts";

const data = {
  headers: ["Name", "Notes"],
  rows: [["Alpha", "first\nsecond"], ["Beta", "tab\tinside"]],
};

test("html escaping keeps user text inert and preserves newlines as breaks", () => {
  assert.equal(
    markdownTableHtml({ headers: ["<b>Name</b>", "A&B"], rows: [["line1\nline2", "<script>alert(\"x\") & 'y'</script>"]] }),
    '<table><thead><tr><th>&lt;b&gt;Name&lt;/b&gt;</th><th>A&amp;B</th></tr></thead><tbody><tr><td>line1<br>line2</td><td>&lt;script&gt;alert(&quot;x&quot;) &amp; &#39;y&#39;&lt;/script&gt;</td></tr></tbody></table>',
  );
  assert.equal(markdownTableHtml({ headers: [], rows: [] }), "<table></table>");
});

test("payload shape carries UTF-8 HTML and plain text blobs", async () => {
  const content = tableClipboardContent(
    { outerHTML: '<table><tr><td><a href="https://example.test/a">Alpha</a> &amp; more</td></tr></table>' },
    data,
  );
  assert.equal(content.html, '<meta charset="utf-8"><table><tr><td><a href="https://example.test/a">Alpha</a> &amp; more</td></tr></table>');
  assert.equal(content.text, "Name\tNotes\nAlpha\tfirst second\nBeta\ttab inside");

  const payload = tableClipboardPayload(content);
  assert.deepEqual(Object.keys(payload), ["text/html", "text/plain"]);
  assert.equal(payload["text/html"].type, "text/html");
  assert.equal(payload["text/plain"].type, "text/plain");
  assert.equal(await payload["text/html"].text(), content.html);
  assert.equal(await payload["text/plain"].text(), content.text);
});

test("missing or invalid rendered table falls back to an escaped HTML table", () => {
  const expected = "<meta charset=\"utf-8\">" + markdownTableHtml(data);
  assert.equal(tableClipboardContent(null, data).html, expected);
  assert.equal(tableClipboardContent({ outerHTML: "  " }, data).html, expected);
  assert.equal(tableClipboardContent({ outerHTML: "<div>not a table</div>" }, data).html, expected);
});

test("plain fallback text is readable and flattened per row", () => {
  assert.equal(markdownTablePlainText({
    headers: ["A", "B"],
    rows: [["1\t2", "line1\nline2"], ["<x>", "&"]],
  }), "A\tB\n1 2\tline1 line2\n<x>\t&");
  assert.equal(markdownTablePlainText({ headers: [], rows: [] }), "");
});

test("clipboard writer prefers rich data, degrades to plain text, and reports failure", async () => {
  const content = tableClipboardContent(null, data);

  let captured: Record<string, Blob> | undefined;
  assert.equal(await writeTableClipboard(content, { write: async () => undefined }, items => {
    captured = items;
    return {} as ClipboardItem;
  }), "rich");
  assert.deepEqual(Object.keys(captured ?? {}), ["text/html", "text/plain"]);

  const written: string[] = [];
  assert.equal(await writeTableClipboard(content, { writeText: async text => { written.push(text); } }), "plain");
  assert.deepEqual(written, [content.text]);

  written.length = 0;
  assert.equal(await writeTableClipboard(content, {
    write: async () => { throw new Error("rich clipboard unavailable"); },
    writeText: async text => { written.push(text); },
  }, () => ({}) as ClipboardItem), "plain");
  assert.deepEqual(written, [content.text]);

  assert.equal(await writeTableClipboard(content, {
    write: async () => { throw new Error("rich clipboard unavailable"); },
    writeText: async () => { throw new Error("plain clipboard unavailable"); },
  }, () => ({}) as ClipboardItem), "failed");

  assert.equal(await writeTableClipboard(content, {}), "failed");
});
