// A proper (non-regex) wikitext tokenizer. A single left-to-right character
// scan turns wikitext into a flat list of top-level nodes, correctly finding
// the boundaries of every nestable construct by honoring nesting — the thing a
// regex fundamentally can't do. Container nodes keep their raw inner text so a
// consumer can recurse by re-tokenizing it (templates, tables, and links can
// all contain more constructs, including the [[File:…]] refs the image disc
// needs). No imports — must stay importable headless, and is bun-tested.
//
// Node shapes (discriminated on `type`):
//   { type: "text",     value }                      plain run of text
//   { type: "comment" }                              <!-- … -->            (dropped by consumers)
//   { type: "nowiki",   value }                      <nowiki>…</nowiki>    literal inner text
//   { type: "ref" }                                  <ref>…</ref> / <ref/> (dropped)
//   { type: "link",     target, args, raw }          [[target|arg|arg]]    args = raw segment strings
//   { type: "template", name, args, raw }            {{name|arg|arg}}      args = raw segment strings
//   { type: "table",    raw }                        {| … |}               raw = inner wikitext
//   { type: "gallery",  entries, raw }               <gallery>…</gallery>  entries = {file, caption}[]
//
// `link`/`template` args are kept as RAW strings (not pre-parsed) so a caller
// re-tokenizes only what it needs — a template body for nested File refs, a
// caption for its display text. `table`/`gallery` keep raw inner likewise.

/**
 * @typedef {{type:"text" | "nowiki",value:string} | {type:"comment" | "ref"} |
 * {type:"link",target:string,args:string[],raw:string} |
 * {type:"template",name:string,args:string[],raw:string} |
 * {type:"table",raw:string} | {type:"gallery",entries:{file:string,caption:string}[],raw:string}} WikiNode
 */

// Find the end index (exclusive) of the brace/bracket construct that OPENS at
// `start` ("{{", "{|", or "[["), honoring every nested construct so the close
// we return is the matching one, not the first stray delimiter. Mutually
// recursive: any nested opener is skipped as a whole unit. Returns -1 if the
// construct is unbalanced (caller then treats the opener as literal text).
/** @param {string} src @param {number} start @returns {number} */
export function boundOf(src, start) {
  const open = src.slice(start, start + 2);
  const close = open === "{{" ? "}}" : open === "{|" ? "|}" : open === "[[" ? "]]" : null;
  if (!close) return -1;
  let j = start + 2;
  while (j < src.length) {
    const two = src.charAt(j) + src.charAt(j + 1);
    if (two === close) return j + 2;
    if (two === "{{" || two === "{|" || two === "[[") {
      const nested = boundOf(src, j);
      if (nested !== -1) {
        j = nested;
        continue;
      }
    }
    j++;
  }
  return -1;
}

// Case-insensitive: does `src` at `i` begin an HTML-ish tag `<name` …? Returns
// the char after the tag name if so (so the caller can read attrs / the ">"),
// else -1. Matches an opening tag only (`<name` not `</name`).
/** @param {string} src @param {number} i @param {string} name */
function tagOpenAt(src, i, name) {
  if (src[i] !== "<") return -1;
  const slice = src.slice(i + 1, i + 1 + name.length).toLowerCase();
  if (slice !== name) return -1;
  const after = src.at(i + 1 + name.length);
  // Next char must delimit the tag name (space, >, / …) so <references> ≠ <ref>.
  if (after === undefined) return -1;
  if (/[a-z0-9]/i.test(after)) return -1;
  return i + 1 + name.length;
}

// Split a link/template inner on TOP-LEVEL "|" only, so a pipe inside a nested
// [[…]] / {{…}} / {|…|} isn't treated as an argument separator.
/** @param {string} inner */
export function splitTopLevel(inner) {
  const parts = [];
  let cur = "";
  let i = 0;
  while (i < inner.length) {
    const two = inner.charAt(i) + inner.charAt(i + 1);
    if (two === "{{" || two === "{|" || two === "[[") {
      const end = boundOf(inner, i);
      if (end !== -1) {
        cur += inner.slice(i, end);
        i = end;
        continue;
      }
    }
    if (inner[i] === "|") {
      parts.push(cur);
      cur = "";
      i++;
      continue;
    }
    cur += inner.charAt(i);
    i++;
  }
  parts.push(cur);
  return parts;
}

// Parse a <gallery> body into { file, caption } entries. Each non-blank line is
// "Filename|optional caption"; the filename may omit the File:/Image: prefix
// (galleries usually do). Caller canonicalizes the file name.
/** @param {string} inner */
function parseGallery(inner) {
  const entries = [];
  for (const rawLine of inner.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const pipe = line.indexOf("|");
    const file = (pipe === -1 ? line : line.slice(0, pipe)).trim();
    if (!file) continue;
    const caption = pipe === -1 ? "" : line.slice(pipe + 1).trim();
    entries.push({ file, caption });
  }
  return entries;
}

/**
 * Tokenize wikitext into a flat list of top-level nodes.
 * @param {string} src
 * @returns {WikiNode[]}
 */
export function tokenize(src) {
  /** @type {WikiNode[]} */
  const nodes = [];
  let text = "";
  let i = 0;
  const flush = () => {
    if (text) nodes.push({ type: "text", value: text });
    text = "";
  };
  while (i < src.length) {
    const c = src.charAt(i);

    // <!-- comment -->
    if (c === "<" && src.startsWith("<!--", i)) {
      const e = src.indexOf("-->", i + 4);
      flush();
      nodes.push({ type: "comment" });
      i = e === -1 ? src.length : e + 3;
      continue;
    }

    if (c === "<") {
      // <nowiki>…</nowiki> — literal inner text
      const nw = tagOpenAt(src, i, "nowiki");
      if (nw !== -1) {
        const gt = src.indexOf(">", nw);
        // self-closing <nowiki/>
        if (gt !== -1 && src[gt - 1] === "/") {
          flush();
          nodes.push({ type: "nowiki", value: "" });
          i = gt + 1;
          continue;
        }
        const close = src.toLowerCase().indexOf("</nowiki>", gt);
        flush();
        nodes.push({
          type: "nowiki",
          value: gt === -1 ? "" : src.slice(gt + 1, close === -1 ? src.length : close),
        });
        i = close === -1 ? src.length : close + "</nowiki>".length;
        continue;
      }

      // <ref …>…</ref> or <ref …/> — dropped
      const rf = tagOpenAt(src, i, "ref");
      if (rf !== -1) {
        const gt = src.indexOf(">", rf);
        if (gt === -1) {
          text += c;
          i++;
          continue;
        }
        flush();
        nodes.push({ type: "ref" });
        if (src[gt - 1] === "/") {
          i = gt + 1; // self-closing
        } else {
          const close = src.toLowerCase().indexOf("</ref>", gt);
          i = close === -1 ? src.length : close + "</ref>".length;
        }
        continue;
      }

      // <gallery …>…</gallery>
      const gl = tagOpenAt(src, i, "gallery");
      if (gl !== -1) {
        const gt = src.indexOf(">", gl);
        if (gt !== -1 && src[gt - 1] !== "/") {
          const close = src.toLowerCase().indexOf("</gallery>", gt);
          const inner = src.slice(gt + 1, close === -1 ? src.length : close);
          flush();
          nodes.push({ type: "gallery", entries: parseGallery(inner), raw: inner });
          i = close === -1 ? src.length : close + "</gallery>".length;
          continue;
        }
      }
    }

    // {{ template }}
    if (c === "{" && src[i + 1] === "{") {
      const end = boundOf(src, i);
      if (end !== -1) {
        const inner = src.slice(i + 2, end - 2);
        const args = splitTopLevel(inner);
        flush();
        nodes.push({ type: "template", name: args[0].trim(), args: args.slice(1), raw: inner });
        i = end;
        continue;
      }
    }

    // {| table |}
    if (c === "{" && src[i + 1] === "|") {
      const end = boundOf(src, i);
      if (end !== -1) {
        flush();
        nodes.push({ type: "table", raw: src.slice(i + 2, end - 2) });
        i = end;
        continue;
      }
    }

    // [[ link ]]
    if (c === "[" && src[i + 1] === "[") {
      const end = boundOf(src, i);
      if (end !== -1) {
        const inner = src.slice(i + 2, end - 2);
        const args = splitTopLevel(inner);
        flush();
        nodes.push({ type: "link", target: args[0].trim(), args: args.slice(1), raw: inner });
        i = end;
        continue;
      }
    }

    text += c;
    i++;
  }
  flush();
  return nodes;
}
