// Page's standalone HTML shell. The shared tree-to-Markdown projection lives
// in sdk/gui/rich-text-export.ts; the Export flow owns VFS format/save choices.

// Standalone, self-styled HTML document (Times body, sans headings) —
// readable on its own, independent of the desktop's app CSS.
export function toHtmlDocument(path: string | null | undefined, body: string) {
  const title = stripExt(pathBase(path)) || "Document";
  return [
    "<!doctype html>",
    '<html lang="en">',
    '<meta charset="utf-8">',
    `<title>${escapeHtml(title)}</title>`,
    "<style>",
    "  body{font-family:Times New Roman,serif;font-size:14px;line-height:1.5;max-width:780px;margin:2em auto;padding:0 1em;color:#1a1a1a}",
    "  h1,h2,h3{font-family:Arial,sans-serif}",
    "  blockquote{margin:0.5em 0;padding:4px 12px;border-left:3px solid #aaa;color:#555;font-style:italic}",
    "  pre{padding:8px 10px;background:#f3f1e8;border:1px solid #ccc8b0;white-space:pre-wrap}",
    "  img{max-width:100%}",
    "</style>",
    "<body>",
    body,
    "</body>",
    "</html>",
  ].join("\n");
}

function escapeHtml(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function pathBase(path: string | null | undefined) {
  if (!path) return "";
  return path.slice(path.lastIndexOf("/") + 1);
}

function stripExt(name: string) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}
