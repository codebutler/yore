// Pull [[File:…]] / [[Image:…]] plates out of EB1911 wikitext and turn them
// into <figure>/<img> markup keyed by a stable, filesystem-safe name. Shared by
// the encyclopedia ingest (which embeds the figures in article HTML and records
// the referenced files) and bun-tested in isolation.
//
// Parsing is done with a proper tokenizer (wikitext-tokenizer.js), NOT regex:
// EB1911 plates are frequently nested inside {{center|…}} / other templates,
// {| … |} tables, and <gallery> blocks. The old regex ingest stripped those
// whole regions *before* looking for images, silently dropping ~10% of plates
// (measured against live Wikisource). extractFigures now walks the token tree
// and LIFTS every figure — however deeply nested — out to the top level, so the
// downstream template/table strips can no longer delete it. Everything that is
// NOT an image is passed through byte-for-byte, so prose rendering is unchanged.

import { tokenize } from "./wikitext-tokenizer.js";

// MediaWiki image option keywords (everything that is NOT the caption). The
// caption is the last pipe-segment that matches none of these.
const FORMAT_KEYWORDS = new Set([
  "thumb",
  "thumbnail",
  "frame",
  "framed",
  "frameless",
  "border",
  "right",
  "left",
  "center",
  "centre",
  "none",
  "baseline",
  "sub",
  "super",
  "top",
  "text-top",
  "middle",
  "bottom",
  "text-bottom",
]);

function isOption(seg) {
  const s = seg.trim().toLowerCase();
  if (!s) return true;
  if (FORMAT_KEYWORDS.has(s)) return true;
  // Sizing + keyword=value options (upright, link=, alt=, page=, lang=, class=, …).
  if (/^\d+\s*px$/.test(s)) return true;
  if (/^x\d+\s*px$/.test(s)) return true;
  if (/^\d+x\d+\s*px$/.test(s)) return true;
  if (/^upright(\s*=\s*[\d.]+)?$/.test(s)) return true;
  if (/^(link|alt|page|lang|class|upright|thumbtime|start|end|loop|muted)\s*=/.test(s)) return true;
  return false;
}

// Canonical MediaWiki filename: drop the File:/Image: prefix, trim, turn
// spaces into underscores, upper-case the first character. This is what
// Commons resolves (space and underscore are equivalent there).
export function canonicalFile(target) {
  let f = target.replace(/^\s*(file|image)\s*:\s*/i, "").trim();
  f = f.replace(/\s+/g, "_");
  if (f) f = f[0].toUpperCase() + f.slice(1);
  return f;
}

// Filesystem / ISO-safe name used both as the on-disc filename and the
// data-omnia-img attribute. Keeps the extension; collapses every other
// unsafe char to "_".
export function safeName(canonical) {
  return canonical.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/_+/g, "_");
}

function escapeHtml(t) {
  return t
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Reduce caption wikitext to plain text: links → their label, drop bold/italic
// markers, and strip any residual markup characters.
function captionText(raw) {
  let s = raw;
  s = s.replace(/\[\[[^\]|]*\|([^\]]+)\]\]/g, "$1");
  s = s.replace(/\[\[([^\]]+)\]\]/g, "$1");
  s = s.replace(/'''([^']+)'''/g, "$1");
  s = s.replace(/''([^']+)''/g, "$1");
  s = s.replace(/<\/?[a-z][^>]*>/gi, "");
  s = s.replace(/[{}[\]]/g, "");
  return s.replace(/\s+/g, " ").trim();
}

function isFileTarget(target) {
  return /^\s*(file|image)\s*:/i.test(target);
}

// Build <figure> markup for a canonical file + caption, and record the ref.
function figureMarkup(canonical, caption, collect) {
  if (!canonical) return "";
  const name = safeName(canonical);
  if (collect) collect({ file: canonical, name });
  const alt = caption ? ` alt="${escapeHtml(caption)}"` : "";
  const cap = caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : "";
  return `<figure class="omnia-fig"><img data-omnia-img="${escapeHtml(name)}"${alt}>${cap}</figure>`;
}

// A [[File:…]] link node → figure markup. Caption = last non-option arg.
function figureFromLink(node, collect) {
  const canonical = canonicalFile(node.target);
  let caption = "";
  for (let k = node.args.length - 1; k >= 0; k--) {
    if (!isOption(node.args[k])) {
      caption = captionText(node.args[k]);
      break;
    }
  }
  return figureMarkup(canonical, caption, collect);
}

// A <gallery> entry → figure markup.
function figureFromGallery(entry, collect) {
  return figureMarkup(canonicalFile(entry.file), captionText(entry.caption), collect);
}

// Emit figure markup for EVERY plate found anywhere inside a container's raw
// inner wikitext (template body or table body), recursing through further
// nesting. Drops all non-image content — the container is chrome we discard
// once its figures are lifted out. Returns "" (and collects nothing) when the
// container holds no plate, so the caller can keep it for downstream handling.
function figuresFromRaw(raw, collect) {
  let out = "";
  for (const n of tokenize(raw)) {
    if (n.type === "link") {
      if (isFileTarget(n.target)) out += figureFromLink(n, collect);
    } else if (n.type === "template" || n.type === "table") {
      out += figuresFromRaw(n.raw, collect);
    } else if (n.type === "gallery") {
      for (const e of n.entries) out += figureFromGallery(e, collect);
    }
  }
  return out;
}

/**
 * Replace every plate reference — bare, or nested in a template / table /
 * gallery — with figure markup lifted to the top level, and collect the
 * referenced files. Non-image content passes through unchanged.
 * @param {string} wikitext
 * @param {(ref: {file: string, name: string}) => void} [collect]
 * @returns {string}
 */
export function extractFigures(wikitext, collect) {
  let out = "";
  for (const n of tokenize(wikitext)) {
    switch (n.type) {
      case "text":
      case "nowiki":
        out += n.value;
        break;
      case "comment":
      case "ref":
        break; // dropped (the downstream pipeline drops these too)
      case "gallery":
        for (const e of n.entries) out += figureFromGallery(e, collect);
        break;
      case "link":
        // File/Image → figure; any other wikilink is preserved verbatim so the
        // downstream xref regex still turns it into an <a data-xref>.
        out += isFileTarget(n.target) ? figureFromLink(n, collect) : `[[${n.raw}]]`;
        break;
      case "template": {
        // Lift any plate(s) inside the template out; if it holds none, keep the
        // template verbatim for the downstream template stripper.
        const figs = figuresFromRaw(n.raw, collect);
        out += figs || `{{${n.raw}}}`;
        break;
      }
      case "table": {
        const figs = figuresFromRaw(n.raw, collect);
        out += figs || `{|${n.raw}|}`;
        break;
      }
    }
  }
  return out;
}
