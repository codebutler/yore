// Lightweight source → API-doc extraction for the Help app's "System APIs"
// section. Given a module's source text, it pulls out the file's leading
// header comment (described as the authoritative spec in CLAUDE.md) and the
// signatures of its exported functions / consts / classes, each with the
// doc comment that immediately precedes it.
//
// Pure string-in/string-out (no DOM, no fetch, no regex on the live module
// graph), so it imports cleanly under `bun test`. The Help app fetches each
// curated module's source and feeds it here; the markdown is rendered the
// same as any other help page.
//
// This is deliberately a pragmatic parser, not a real JS parser: it reads
// `export function/async function/const/class` declarations line by line.
// That covers the shared SDK surface (which is written in this plain style)
// without dragging in a parser dependency.
//
// Stays .js (not ported to .ts, #438 F3 audit): `scripts/build-help-index.mjs`
// imports this module directly under plain `node` (no transpile step — see
// the TypeScript section of CLAUDE.md, "a page must be SW-controlled before
// it imports .ts"), so a `.ts` extension here would break
// `node scripts/build-help-index.mjs` / `bun run check:help-index`. Typed
// tightly via JSDoc instead so it's still checked (loosely) by jsconfig.json.

/**
 * @typedef {{ name: string, kind: string, signature: string, doc: string }} ExportEntry
 * @typedef {{ name?: string, type?: string, desc?: string }} DocParam
 * @typedef {{ type?: string, desc?: string }} DocReturns
 */
type ExportEntry = { name: string; kind: string; signature: string; doc: string };
type DocParam = { name?: string; type?: string; desc?: string };
type DocReturns = { type?: string; desc?: string };

/**
 * @param {string[]} block
 * @returns {string}
 */
function stripCommentMarkers(block: string[]): string {
  return block
    .map((l) =>
      l
        .replace(/^\s*\/\*\*?/, "")
        .replace(/\*\/\s*$/, "")
        .replace(/^\s*\*\s?/, "")
        .replace(/^\s*\/\/\s?/, ""),
    )
    .join("\n")
    .trim();
}

// The contiguous comment block at the very top of the file (after an
// optional shebang / blank lines), whether `//` lines or a `/* */` block.
/**
 * @param {string} source
 * @returns {string}
 */
export function extractHeader(source: string): string {
  const lines = String(source || "").split("\n");
  let i = 0;
  while (i < lines.length && (lines[i].trim() === "" || lines[i].startsWith("#!"))) i++;
  const block = [];
  if (lines[i] && lines[i].trim().startsWith("//")) {
    while (i < lines.length && lines[i].trim().startsWith("//")) block.push(lines[i++]);
  } else if (lines[i] && lines[i].trim().startsWith("/*")) {
    while (i < lines.length) {
      block.push(lines[i]);
      if (lines[i].includes("*/")) break;
      i++;
    }
  }
  return stripCommentMarkers(block);
}

// The comment block (JSDoc `/** */` or a run of `//` lines) immediately
// above line index `idx`, if any. Blank lines break the association.
/**
 * @param {string[]} lines
 * @param {number} idx
 * @returns {string}
 */
function docAbove(lines: string[], idx: number): string {
  let i = idx - 1;
  if (i < 0) return "";
  const trimmed = lines[i].trim();
  const block = [];
  if (trimmed.endsWith("*/")) {
    while (i >= 0) {
      block.unshift(lines[i]);
      if (lines[i].trim().startsWith("/*")) break;
      i--;
    }
  } else if (trimmed.startsWith("//")) {
    while (i >= 0 && lines[i].trim().startsWith("//")) block.unshift(lines[i--]);
  }
  return stripCommentMarkers(block);
}

// Build a readable signature from a declaration line. Multi-line / complex
// parameter lists collapse to `name(…)` rather than guessing.
/**
 * @param {string} name
 * @param {string} afterName
 * @returns {string}
 */
function signatureFor(name: string, afterName: string): string {
  const open = afterName.indexOf("(");
  if (open === -1) return name; // const value, class, etc.
  const rest = afterName.slice(open);
  const close = rest.indexOf(")");
  if (close === -1) return `${name}(…)`;
  const params = rest.slice(1, close).trim();
  return params ? `${name}(${params})` : `${name}()`;
}

const DECL = [
  // export function foo( / export async function foo( / export function foo<T>(
  {
    re: /^export\s+(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*(?:<[^(]*>)?\s*(\(.*)?$/,
    kind: "function",
  },
  // export class Foo
  { re: /^export\s+class\s+([A-Za-z0-9_$]+)/, kind: "class" },
  // export const foo = (args) => / export const foo = async (args) =>
  { re: /^export\s+const\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?(\(.*)?=>/, kind: "function" },
  // export const NAME = value / export const NAME: Type = value (constant / non-arrow)
  { re: /^export\s+const\s+([A-Za-z0-9_$]+)\s*(?::[^=]+)?=/, kind: "const" },
];

/**
 * @param {string} source
 * @returns {ExportEntry[]}
 */
export function extractExports(source: string): ExportEntry[] {
  const lines = String(source || "").split("\n");
  /** @type {ExportEntry[]} */
  const out: ExportEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith("export")) continue;
    for (const { re, kind } of DECL) {
      const m = line.match(re);
      if (!m) continue;
      const name = m[1];
      const after = line.slice(line.indexOf(name) + name.length);
      const signature = kind === "function" ? signatureFor(name, after) : name;
      out.push({ name, kind, signature, doc: docAbove(lines, i) });
      break; // first matching pattern wins
    }
  }
  return out;
}

// Tidy JSDoc tags inside an extracted doc comment into readable markdown:
// `@param` lines collect into a Parameters table, `@returns` becomes a
// "Returns" line, and the remaining prose passes through. Plain (tag-free)
// doc text is returned untouched.
/**
 * @param {string} [t]
 * @returns {string}
 */
function cleanType(t: string): string {
  return t ? t.replace(/^\{|\}$/g, "") : "";
}

/**
 * @param {string} doc
 * @returns {string}
 */
export function formatJsDoc(doc: string): string {
  if (!doc || !doc.includes("@")) return doc;
  const prose = [];
  /** @type {DocParam[]} */
  const params: DocParam[] = [];
  /** @type {DocReturns | null} */
  let returns: DocReturns | null = null;
  for (const raw of doc.split("\n")) {
    const line = raw.trim();
    let m = line.match(/^@param\s+(?:(\{.*?\})\s+)?(\[?[\w.$]+\]?)\s*-?\s*(.*)$/);
    if (m) {
      params.push({ name: m[2], type: cleanType(m[1]), desc: m[3] });
      continue;
    }
    m = line.match(/^@returns?\s+(?:(\{.*?\})\s+)?(.*)$/);
    if (m) {
      returns = { type: cleanType(m[1]), desc: m[2] };
      continue;
    }
    if (/^@(example|type|typedef|template)\b/.test(line)) continue;
    prose.push(raw);
  }
  const out = [prose.join("\n").trim()];
  if (params.length) {
    out.push("", "| Parameter | Type | Description |", "| --- | --- | --- |");
    for (const p of params) {
      out.push(`| \`${p.name}\` | ${p.type ? "`" + p.type + "`" : "—"} | ${p.desc || ""} |`);
    }
  }
  if (returns) {
    const type = returns.type ? ` \`${returns.type}\`` : "";
    out.push("", `**Returns**${type}${returns.desc ? " — " + returns.desc : ""}`);
  }
  return out.join("\n").trim();
}

// Render one module's extracted API as a markdown help page. `seeAlso` is an
// optional list of `{ title, value }` cross-references rendered as a trailing
// "See also" section of `help://` links (the MSDN-style cross-referencing).
/**
 * @param {{ title: string, path: string, source: string, seeAlso?: { title: string, value: string }[] }} opts
 * @returns {string}
 */
export function moduleApiMarkdown({
  title,
  path,
  source,
  seeAlso = [],
}: {
  title: string;
  path: string;
  source: string;
  seeAlso?: { title: string; value: string }[];
}): string {
  const header = extractHeader(source);
  const exps = extractExports(source);
  const lines = [`# ${title}`, "", `Module: \`${path}\``, ""];
  if (header) lines.push(header, "");
  lines.push("## Exports", "");
  if (exps.length === 0) {
    lines.push("_No exported declarations found._", "");
  } else {
    for (const e of exps) {
      const tag = e.kind === "const" ? " _(constant)_" : e.kind === "class" ? " _(class)_" : "";
      lines.push(`### \`${e.signature}\`${tag}`, "");
      const doc = formatJsDoc(e.doc);
      if (doc) lines.push(doc, "");
    }
  }
  if (seeAlso.length) {
    lines.push("## See also", "");
    for (const ref of seeAlso) lines.push(`- [${ref.title}](help://${ref.value})`);
    lines.push("");
  }
  return lines.join("\n");
}

// Linkify inline-code mentions of known API tokens into `help://` links —
// the MSDN deep cross-referencing. `map` is token → help value (e.g.
// "bus.js" → "sysapi:js/bus.js", "mountWindow" → "sysapi:js/app-mount.js").
// Only single-backtick inline code is touched, and fenced code blocks are
// skipped, so signatures/examples aren't rewritten. Tokens that are already
// part of a markdown link are left alone.
/**
 * @param {string} md
 * @param {Map<string, string>} map
 * @returns {string}
 */
export function linkifyInlineCode(md: string, map: Map<string, string>): string {
  if (!md || !map || map.size === 0) return md;
  let inFence = false;
  return String(md)
    .split("\n")
    .map((line) => {
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      return line.replace(/`([^`]+)`(\]\()?/g, (whole, tok, linkLabel) => {
        if (linkLabel) return whole; // `tok` is an existing link's label
        const value = map.get(tok);
        return value ? `[\`${tok}\`](help://${value})` : whole;
      });
    })
    .join("\n");
}

// Overview page for the System APIs section, built from the catalog the Help
// app declares. `catalog` is `[{ group, items: [{ title, value, blurb }] }]`.
/**
 * @param {{ group: string, items: { title: string, value: string, blurb?: string }[] }[]} catalog
 * @returns {string}
 */
export function systemApiIndexMarkdown(
  catalog: { group: string; items: { title: string; value: string; blurb?: string }[] }[],
): string {
  const lines = [
    "# System APIs",
    "",
    "These are the shared `pc` modules an app can import from the `js/` tree —",
    "window creation, dialogs, notifications, the filesystem, the event bus,",
    "and more. Each page is generated from the module's own source: its header",
    "comment plus the signatures of everything it exports.",
    "",
  ];
  for (const section of catalog || []) {
    lines.push(`## ${section.group}`, "");
    for (const item of section.items) {
      const blurb = item.blurb ? ` — ${item.blurb}` : "";
      lines.push(`- [${item.title}](help://${item.value})${blurb}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
