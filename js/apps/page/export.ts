// Export converters — turn the Write editor body into an HTML-document
// string or a Markdown string. The shared Export flow (js/doc-export.js)
// owns format choice + saving the result into the VFS; this module is
// just the content conversion. No build step, no vendored library — the
// Markdown writer is a small walker that knows the tag set the Write
// toolbar produces.

// Standalone, self-styled HTML document (Times body, sans headings) —
// readable on its own, independent of the desktop's app CSS.
export function toHtmlDocument(entry: { path: string | null; editor: { innerHTML: string } }) {
  const title = stripExt(pathBase(entry.path)) || "Document";
  const body = entry.editor.innerHTML;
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

export function toMarkdown(entry: { editor: { childNodes: Iterable<DomWalkNode> } }) {
  return htmlToMarkdown(entry.editor).trim() + "\n";
}

// ── Markdown writer ──────────────────────────────────────────────────
//
// Minimal walker covering the tag set the Write toolbar produces.
// Anything unrecognized falls through to its children's serialization,
// so unknown wrappers don't lose content.
//
// A structural (not DOM-lib) node shape on purpose: this module is also
// reached from page/index.ts's DOM-free lifecycle (the no-DOM gate compiles
// that file without the `dom` lib), so real Node/Element types aren't
// available here — the runtime value is always a genuine DOM node, this
// interface just names the subset the walker reads.
interface DomWalkNode {
  nodeType: number;
  nodeValue: string | null;
  tagName: string;
  textContent: string;
  children: Iterable<DomWalkNode>;
  childNodes: Iterable<DomWalkNode>;
  getAttribute: (arg0: string) => string;
  outerHTML: string;
}

// Walk state: the writer accumulates output pieces (all strings) into `out`,
// threading list nesting depth + ordered/ordinal bookkeeping through `ctx`.
interface WalkCtx {
  listDepth: number;
  ordered?: boolean;
  ordinal?: number;
}

function htmlToMarkdown(root: { childNodes: Iterable<DomWalkNode> }) {
  const out: string[] = [];
  for (const child of root.childNodes)
    walk(child, out, { listDepth: 0, ordered: false, ordinal: 1 });
  return out.join("").replace(/\n{3,}/g, "\n\n");
}

function walk(node: DomWalkNode, out: string[], ctx: WalkCtx) {
  if (node.nodeType === 3) {
    // text
    out.push(escapeMd(node.nodeValue ?? ""));
    return;
  }
  if (node.nodeType !== 1) return;
  const tag = node.tagName;
  switch (tag) {
    case "P":
    case "DIV":
      walkChildren(node, out, ctx);
      out.push("\n\n");
      return;
    case "BR":
      out.push("  \n");
      return;
    case "STRONG":
    case "B":
      out.push("**");
      walkChildren(node, out, ctx);
      out.push("**");
      return;
    case "EM":
    case "I":
      out.push("*");
      walkChildren(node, out, ctx);
      out.push("*");
      return;
    case "S":
    case "STRIKE":
    case "DEL":
      out.push("~~");
      walkChildren(node, out, ctx);
      out.push("~~");
      return;
    case "U":
      // No portable Markdown for underline; pass through as HTML.
      out.push("<u>");
      walkChildren(node, out, ctx);
      out.push("</u>");
      return;
    case "H1":
      out.push("# ");
      walkChildren(node, out, ctx);
      out.push("\n\n");
      return;
    case "H2":
      out.push("## ");
      walkChildren(node, out, ctx);
      out.push("\n\n");
      return;
    case "H3":
      out.push("### ");
      walkChildren(node, out, ctx);
      out.push("\n\n");
      return;
    case "H4":
      out.push("#### ");
      walkChildren(node, out, ctx);
      out.push("\n\n");
      return;
    case "H5":
      out.push("##### ");
      walkChildren(node, out, ctx);
      out.push("\n\n");
      return;
    case "H6":
      out.push("###### ");
      walkChildren(node, out, ctx);
      out.push("\n\n");
      return;
    case "BLOCKQUOTE": {
      const buf: string[] = [];
      walkChildren(node, buf, ctx);
      const text = buf.join("").trim();
      for (const line of text.split("\n")) out.push("> " + line + "\n");
      out.push("\n");
      return;
    }
    case "PRE": {
      out.push("```\n");
      out.push(node.textContent.replace(/\n$/, ""));
      out.push("\n```\n\n");
      return;
    }
    case "CODE":
      // Inline code only — block <pre><code> is consumed by the PRE case above.
      out.push("`");
      out.push(node.textContent);
      out.push("`");
      return;
    case "UL":
    case "OL": {
      const ordered = tag === "OL";
      let ordinal = 1;
      for (const li of node.children) {
        if (li.tagName !== "LI") continue;
        const indent = "  ".repeat(ctx.listDepth);
        const marker = ordered ? `${ordinal}. ` : "- ";
        out.push(indent + marker);
        const buf: string[] = [];
        walkChildren(li, buf, { ...ctx, listDepth: ctx.listDepth + 1 });
        // Strip trailing block whitespace from nested content.
        out.push(buf.join("").replace(/\n+$/, ""));
        out.push("\n");
        if (ordered) ordinal++;
      }
      out.push("\n");
      return;
    }
    case "LI":
      // Direct LI outside a UL/OL — render as a bullet.
      out.push("- ");
      walkChildren(node, out, ctx);
      out.push("\n");
      return;
    case "A": {
      const href = node.getAttribute("href") || "";
      const inner: string[] = [];
      walkChildren(node, inner, ctx);
      out.push("[" + inner.join("") + "](" + href + ")");
      return;
    }
    case "IMG": {
      const alt = node.getAttribute("alt") || "";
      const src = node.getAttribute("src") || "";
      out.push("![" + escapeMd(alt) + "](" + src + ")");
      return;
    }
    case "HR":
      out.push("\n---\n\n");
      return;
    case "SVG": {
      // Inline SVG (FancyText) — keep as raw HTML so the export still
      // displays the visual in MD-aware viewers that allow HTML pass-through.
      out.push("\n" + node.outerHTML + "\n\n");
      return;
    }
    default:
      walkChildren(node, out, ctx);
  }
}

function walkChildren(node: { childNodes: Iterable<DomWalkNode> }, out: string[], ctx: WalkCtx) {
  for (const child of node.childNodes) walk(child, out, ctx);
}

// Escape only the characters that would actually start a Markdown
// construct mid-text. Aggressive escaping (every *, _, etc.) bloats
// output and hurts readability.
function escapeMd(text: string) {
  return text.replace(/\\/g, "\\\\").replace(/([[\]`*_])/g, "\\$1");
}

function escapeHtml(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function pathBase(path: string | null) {
  if (!path) return "";
  return path.slice(path.lastIndexOf("/") + 1);
}

function stripExt(name: string) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}
