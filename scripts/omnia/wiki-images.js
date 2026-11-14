/** @import { WikiNode } from "./wikitext-tokenizer.js" */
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

/**
 * @typedef {(ref:{file:string,name:string})=>void} CollectImage
 */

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

/** @param {string} seg */ function isOption(seg) {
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
/** @param {string} target */ export function canonicalFile(target) {
  let f = target.replace(/^\s*(file|image)\s*:\s*/i, "").trim();
  f = f.replace(/\s+/g, "_");
  if (f) f = f[0].toUpperCase() + f.slice(1);
  return f;
}

// Filesystem / ISO-safe name used both as the on-disc filename and the
// data-omnia-img attribute. Keeps the extension; collapses every other
// unsafe char to "_".
/** @param {string} canonical */ export function safeName(canonical) {
  return canonical.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/_+/g, "_");
}

/** @param {string} t */ function escapeHtml(t) {
  return t
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Templates that contribute NOTHING to a caption (soft hyphen, spacers). Every
// other template in a caption ({{sc|Fig.}}, {{small-caps|x}}, {{asc|B.C.}},
// {{Fs|92%|caption}}) renders as its LAST argument — the visible text.
const DROP_TEMPLATES = /^(shy|--|spaces?|nbsp|clear|break|-)$/i;

// Reduce caption wikitext to plain display text via the tokenizer (no regex
// parsing): wikilinks → their label, formatting templates → their text, bold/
// italic markers dropped. Used for both [[File:]] captions and template cap=.
/** @param {WikiNode[]} nodes */
function renderCaptionNodes(nodes) {
  let s = "";
  for (const n of nodes) {
    if (n.type === "text" || n.type === "nowiki") {
      s += n.value;
    } else if (n.type === "link") {
      if (isFileTarget(n.target)) continue; // a nested image in a caption: skip
      s += n.args.length ? n.args[n.args.length - 1] : n.target;
    } else if (n.type === "template") {
      const name = n.name.toLowerCase();
      if (DROP_TEMPLATES.test(name)) continue;
      // The visible text of a formatting template is its last argument.
      if (n.args.length) s += renderCaptionNodes(tokenize(n.args[n.args.length - 1]));
    }
    // table / gallery / comment / ref contribute nothing to a caption
  }
  return s;
}

/** @param {string} raw */
function captionText(raw) {
  return renderCaptionNodes(tokenize(raw))
    .replace(/'''?/g, "")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/[{}[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** @param {string} target */
function isFileTarget(target) {
  return /^\s*(file|image)\s*:/i.test(target);
}

// A template parameter whose value is a filename references a plate — e.g.
// {{Img float|file=…}}, {{multiple image|image1=…|image2=…}}. Key on the
// parameter NAME (so a link=/alt= value is never mistaken for the image) plus
// an image file extension on the value.
const IMAGE_PARAM = /^(file|image|img|photo|picture)\d*$/i;
const IMG_EXT = /\.(jpe?g|png|gif|svg|tiff?|webp|bmp)$/i;

// Parse a template's already-top-level-split args into an ordered Map of named
// parameters (key=value; the first "=" separates, so values may contain "=").
// Positional args (no "=") are skipped — image templates name their file param.
/** @param {string[]} args */
function parseParams(args) {
  /** @type {Map<string,string>} */
  const params = new Map();
  for (const arg of args) {
    const eq = arg.indexOf("=");
    if (eq === -1) continue;
    const key = arg.slice(0, eq).trim().toLowerCase();
    if (key && !params.has(key)) params.set(key, arg.slice(eq + 1));
  }
  return params;
}

// Caption for an image param: prefer a same-indexed cap/caption (image1 →
// caption1), then a bare cap/caption/alt/title.
/** @param {string} key */ /** @param {Map<string,string>} params @param {string} key */
function captionForImageKey(params, key) {
  const idx = key.match(/\d+$/)?.[0] ?? "";
  for (const base of ["caption", "cap", "alt", "title"]) {
    if (idx && params.has(base + idx)) return params.get(base + idx) ?? "";
  }
  for (const base of ["cap", "caption", "alt", "title"]) {
    if (params.has(base)) return params.get(base) ?? "";
  }
  return "";
}

// A DjVu/PDF multipage scan source is not a fetchable plate: neither the bare
// index ("EB1911 - Volume 20.djvu") nor a per-page pseudo-file derived from it
// ("EB1911 - Volume 20.djvu-694.png") exists as a standalone Commons original —
// MediaWiki renders those page thumbnails on the fly. Emitting a figure for one
// yields a permanently unresolvable ref in the image manifest (issue #412), so
// drop the figure entirely; the article keeps its prose.
const SCAN_SOURCE_REF = /\.(djvu|pdf)(-\d+\.(png|jpe?g|gif))?$/i;

// Build <figure> markup for a canonical file + caption, and record the ref.
/** @param {string} canonical @param {string} caption @param {CollectImage | undefined} collect */
function figureMarkup(canonical, caption, collect) {
  if (!canonical || SCAN_SOURCE_REF.test(canonical)) return "";
  const name = safeName(canonical);
  if (collect) collect({ file: canonical, name });
  const alt = caption ? ` alt="${escapeHtml(caption)}"` : "";
  const cap = caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : "";
  return `<figure class="omnia-fig"><img data-omnia-img="${escapeHtml(name)}"${alt}>${cap}</figure>`;
}

// A [[File:…]] link node → figure markup. Caption = last non-option arg.
/** @param {Extract<WikiNode,{type:"link"}>} node @param {CollectImage | undefined} collect */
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
/** @param {{file:string,caption:string}} entry @param {CollectImage | undefined} collect */
function figureFromGallery(entry, collect) {
  return figureMarkup(canonicalFile(entry.file), captionText(entry.caption), collect);
}

// Emit figure markup for every plate reachable from a template — both its
// image PARAMETERS ({{Img float|file=…}}, {{multiple image|image1=…}}) and any
// [[File:…]] / nested template / gallery in its body. Recurses through nesting.
/** @param {Extract<WikiNode,{type:"template"}>} node @param {CollectImage | undefined} collect */
function templateFigures(node, collect) {
  let out = "";
  const params = parseParams(node.args);
  for (const [key, value] of params) {
    const v = value.trim();
    if (IMAGE_PARAM.test(key) && IMG_EXT.test(v)) {
      out += figureMarkup(canonicalFile(v), captionText(captionForImageKey(params, key)), collect);
    }
  }
  // Positional (unnamed) filename argument, e.g. {{raw image|EB1911 …Fig. 6.jpg}}.
  // Guard on an image extension and no wiki markup so a real caption/param is
  // never mistaken for a file. A [[File:…]] positional is handled by the
  // node-tree recursion below instead (it contains "[[").
  for (const arg of node.args) {
    if (arg.includes("=")) continue;
    const v = arg.trim();
    if (IMG_EXT.test(v) && !v.includes("[[") && !v.includes("{{") && !v.includes("\n")) {
      out += figureMarkup(canonicalFile(v), "", collect);
    }
  }
  out += figuresFromNodes(tokenize(node.raw), collect);
  return out;
}

// Emit figure markup for every plate found in a node list, recursing into
// templates (param + body), tables, and galleries. Drops all non-image content
// — the container is chrome we discard once its figures are lifted out. Returns
// "" when nothing is found, so a caller can keep the container for downstream.
/** @param {WikiNode[]} nodes @param {CollectImage | undefined} collect */
function figuresFromNodes(nodes, collect) {
  let out = "";
  for (const n of nodes) {
    if (n.type === "link") {
      if (isFileTarget(n.target)) out += figureFromLink(n, collect);
    } else if (n.type === "template") {
      out += templateFigures(n, collect);
    } else if (n.type === "table") {
      out += figuresFromNodes(tokenize(n.raw), collect);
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
        // Lift any plate(s) inside the template out — image params AND nested
        // File links; if it holds none, keep the template verbatim for the
        // downstream template stripper.
        const figs = templateFigures(n, collect);
        out += figs || `{{${n.raw}}}`;
        break;
      }
      case "table": {
        const figs = figuresFromNodes(tokenize(n.raw), collect);
        out += figs || `{|${n.raw}|}`;
        break;
      }
    }
  }
  return out;
}
