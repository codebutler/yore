// Pure helper: pull [[File:…]] / [[Image:…]] invocations out of EB1911
// wikitext and turn them into <figure>/<img> markup keyed by a stable,
// filesystem-safe name. Shared by the encyclopedia ingest (which embeds the
// figures in article HTML and records the referenced files) and bun-tested in
// isolation. No imports — must stay importable headless.
//
// EB1911 article wikitext (after ProofreadPage transclusion) carries the
// original plate references, e.g.
//   [[File:EB1911 Heart - human heart.jpg|thumb|right|300px|Fig. 1.—The human heart.]]
// The base ingest dropped these (images weren't packaged); issue #291 keeps
// them so the optional "Omnia Images" disc can supply the scans.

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

// Split inner wikitext on top-level "|" only — respecting nested [[…]] and
// {{…}} so a caption that itself contains a wikilink isn't shredded.
function splitTopLevel(inner) {
  const parts = [];
  let depthB = 0;
  let depthC = 0;
  let cur = "";
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    const n = inner[i + 1];
    if (c === "[" && n === "[") {
      depthB++;
      cur += "[[";
      i++;
    } else if (c === "]" && n === "]") {
      depthB--;
      cur += "]]";
      i++;
    } else if (c === "{" && n === "{") {
      depthC++;
      cur += "{{";
      i++;
    } else if (c === "}" && n === "}") {
      depthC--;
      cur += "}}";
      i++;
    } else if (c === "|" && depthB === 0 && depthC === 0) {
      parts.push(cur);
      cur = "";
    } else {
      cur += c;
    }
  }
  parts.push(cur);
  return parts;
}

// Find the end index (exclusive) of a "[[" starting at `start`, honoring
// nested "[[ ]]". Returns -1 if unbalanced.
function matchBrackets(s, start) {
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    if (s[i] === "[" && s[i + 1] === "[") {
      depth++;
      i++;
    } else if (s[i] === "]" && s[i + 1] === "]") {
      depth--;
      i++;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/**
 * Replace every [[File:…]] / [[Image:…]] in `wikitext` with figure markup and
 * collect the referenced files.
 * @param {string} wikitext
 * @param {(ref: {file: string, name: string}) => void} [collect]
 * @returns {string}
 */
export function extractFigures(wikitext, collect) {
  let out = "";
  let i = 0;
  while (i < wikitext.length) {
    if (wikitext[i] === "[" && wikitext[i + 1] === "[") {
      const head = wikitext.slice(i + 2, i + 8).toLowerCase();
      if (head.startsWith("file:") || head.startsWith("image:")) {
        const end = matchBrackets(wikitext, i);
        if (end !== -1) {
          const inner = wikitext.slice(i + 2, end - 2);
          out += figureFor(inner, collect);
          i = end;
          continue;
        }
      }
    }
    out += wikitext[i];
    i++;
  }
  return out;
}

function figureFor(inner, collect) {
  const parts = splitTopLevel(inner);
  const canonical = canonicalFile(parts[0]);
  if (!canonical) return "";
  const name = safeName(canonical);
  // Caption = last non-option segment (after the filename).
  let caption = "";
  for (let k = parts.length - 1; k >= 1; k--) {
    if (!isOption(parts[k])) {
      caption = captionText(parts[k]);
      break;
    }
  }
  if (collect) collect({ file: canonical, name });
  const alt = caption ? ` alt="${escapeHtml(caption)}"` : "";
  const cap = caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : "";
  return `<figure class="omnia-fig"><img data-omnia-img="${escapeHtml(name)}"${alt}>${cap}</figure>`;
}
