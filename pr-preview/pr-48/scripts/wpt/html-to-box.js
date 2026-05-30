// html-to-box — convert a WPT-style HTML test file into pc-ui-canvas's
// box-tree representation. Pure JS, no DOM, no fetch — runs under bun
// test.
//
// Scope (per discussion): `<div>` only. `<span>`, `<p>`, `<br>`,
// `<table>`, replaced elements, inline flow, block-with-margin all
// OUT of scope. We also don't support pseudo-classes, combinators
// (descendant/child/sibling), or attribute selectors — the simple
// background reftests (~75% of css-backgrounds-3) work without them.
//
// Inputs:
//   htmlString — the raw WPT test file
// Output:
//   { tree, viewport: {w, h}, skipReason?: string }
//   tree   — a synthetic root box wrapping the body's `<div>` children.
//            Each box: { style: {camelCaseCssProp: value}, children: [] }
//   skipReason — set when the test uses features we don't support
//            (positioning, floats, tables, etc.). Caller can skip
//            the case rather than mis-render it.
//
// Style merging follows CSS cascade for the slice we support:
//   1. Author <style> rules ordered by specificity, then source order.
//   2. Inline style="..." attribute (always wins over <style> for the
//      properties it touches).
// Specificity is the standard (ids, classes, type) triple.

import { transform as cssTransform } from "../../vendor/lightningcss/lightningcss.mjs";
import {
  expandBackgroundShorthand,
  expandFontShorthand,
  ensureCss,
} from "../../js/lib/pc-ui-canvas/css-parse.js";
void ensureCss;

// CSS shorthand properties our paint pipeline understands as
// shorthands. Each entry maps the shorthand property NAME (hyphen-
// cased) to a function that takes the shorthand value string and
// returns a `{longhandName: value}` map (hyphen-cased). We expand
// these at cascade-merge time so paint only ever reads longhands.
//
// Per CSS, the shorthand sets every longhand it covers — slots the
// declaration didn't explicitly set get their CSS initial value.
// Our expanders currently omit unset slots (cascade fills them in if
// a later longhand is set; otherwise they fall to the paint defaults).
// That's a small deviation from spec for the "shorthand-then-longhand
// override" case, which doesn't appear in our current test corpus.
const SHORTHAND_EXPANDERS = {
  background: expandBackgroundShorthand,
  font: expandFontShorthand,
};

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

// Properties whose presence puts the test outside our supported subset
// (the renderer either won't honor them or will misrender). We mark
// the test as `skipReason` rather than try anyway.
const UNSUPPORTED_PROPS = new Set([
  // position/top/right/bottom/left intentionally REMOVED — yoga supports
  // absolute positioning and per-edge offsets natively, and most WPT
  // position tests can render through that. Tests that need stacking-
  // context features beyond yoga's reach will diff into KNOWN_FAILURES
  // instead of vanishing into UNSUPPORTED, which is the right place for
  // them.
  "float",
  "clear",
  "transform",
]);

// Tags that, if seen inside <body>, mean we're outside our subset
// (inline content, tables, replaced elements that participate in
// flow). The instruction `<p>Test passes if…</p>` is allowed and
// stripped — `<p>` only triggers a skip when it contains another
// styled element or has a style/class/id of its own.
const FOREIGN_TAGS = new Set([
  "table",
  "tr",
  "td",
  "th",
  "ul",
  "ol",
  "li",
  "form",
  "input",
  "button",
  "select",
  "iframe",
  "canvas",
  "video",
  "audio",
]);

// Tags `convert()` drops outright — they're either prose / metadata
// (script, style, link, meta, title, br) or structural wrappers we
// walk through above (head, body, html). A test that styles `<p>` /
// `<span>` for a real visual purpose still flows through — we treat
// those as plain box-yielding elements, and the test's CSS rules pick
// up `display` etc. so the layout matches.
const DROP_AT_CONVERT = new Set([
  "script",
  "style",
  "link",
  "meta",
  "title",
  "head",
  "body",
  "html",
]);


// ── HTML → tree via Bun's HTMLRewriter (lol-html under the hood) ─────
//
// Produces the same shape the rest of the file consumes:
//   { tag, attrs: {name: value}, children: [<node|string>] }
//
// HTMLRewriter is streaming — handlers fire in document order. We
// maintain a stack of "currently-open" nodes; each open-tag handler
// pushes a child onto the top of the stack and registers an end-tag
// handler that pops on close. <style>/<script> text content is the
// only text we care about (CSS rules + script bodies are kept as a
// single string child); other text (the WPT `<p>Test passes if…</p>`
// instructions) gets dropped silently — our renderer can't paint
// inline text anyway.

export function parseHtml(html) {
  const root = { tag: "#root", attrs: {}, children: [] };
  const stack = [root];

  const rewriter = new HTMLRewriter().on("*", {
    element(el) {
      const attrs = {};
      for (const [k, v] of el.attributes) attrs[k] = v;
      const node = { tag: el.tagName, attrs, children: [] };
      stack[stack.length - 1].children.push(node);
      // Void elements (br, meta, link, …) and explicit self-closing
      // (`<foo/>`) don't open a scope. HTMLRewriter exposes both
      // properties for us; selfClosing is the SOURCE form, canHaveContent
      // is the spec-level "can this element contain children".
      const isLeaf = el.selfClosing || VOID_TAGS.has(el.tagName) || !el.canHaveContent;
      if (!isLeaf) {
        stack.push(node);
        el.onEndTag(() => {
          // Pop until we land on this node (handles unmatched closes
          // gracefully — though lol-html normalizes most cases for us).
          while (stack.length > 1 && stack[stack.length - 1] !== node) stack.pop();
          if (stack.length > 1) stack.pop();
        });
      }
    },
    text(t) {
      // <style> body text — collectStyleSheets reads these chunks.
      // <script> body text — ignored.
      // Any other element — kept as a text child so leaf-element text
      // (`<div>X</div>`) can be rendered by paint.js (`paintTextContent`).
      // Mixed inline content (text + elements in the same parent) gets
      // dropped at convert() time — inline-formatting is out of scope.
      const top = stack[stack.length - 1];
      if (top.tag === "script") return;
      if (t.text) top.children.push(t.text);
    },
  });

  rewriter.transform(html);
  return root;
}

// ── CSS extraction + selector matching ───────────────────────────────

// Read all <style> tag contents joined, in document order.
export function collectStyleSheets(root) {
  const out = [];
  walk(root, (node) => {
    if (node.tag === "style") {
      for (const c of node.children) if (typeof c === "string") out.push(c);
    }
  });
  return out.join("\n");
}

function walk(node, fn) {
  if (!node) return;
  fn(node);
  if (Array.isArray(node.children)) {
    for (const c of node.children) if (typeof c === "object") walk(c, fn);
  }
}

// Parse a CSS source via lightningcss into the rule list we use for
// matching. Each entry:
//   { selectors: [{tag, id, classes:Set, specificity:[a,b,c]}],
//     declarations: { propName: typedValue | string },
//     sourceIndex }
//
// Selector grammar supported: tag (`div`), id (`#x`), class (`.y`),
// compound (`div#x.y`). Combinators and pseudo-classes mark the rule
// as `unsupported: true` — we still extract its declarations for
// skip-detection, but don't apply them.
//
// Declarations get stored as TYPED lightningcss values, so paint can
// read them without re-parsing. Unparsed-token-list values (var() etc.)
// fall through as strings.
export function parseStylesheet(css) {
  const rules = [];
  let sourceIndex = 0;
  try {
    cssTransform({
      filename: "x.css",
      code: new TextEncoder().encode(css),
      visitor: {
        Rule(rule) {
          if (rule.type !== "style") return rule;
          const sels = [];
          let unsupported = false;
          for (const compound of rule.value.selectors) {
            const parsed = parseLcssSelector(compound);
            if (!parsed) {
              unsupported = true;
              continue;
            }
            sels.push(parsed);
          }
          const decls = {};
          const ds = rule.value.declarations?.declarations || [];
          for (const d of ds) {
            const isUnparsed = d.value && typeof d.value === "object" && "propertyId" in d.value;
            decls[d.property.toLowerCase()] = isUnparsed ? null : d.value;
          }
          rules.push({
            selectors: sels,
            declarations: decls,
            sourceIndex: sourceIndex++,
            unsupported,
          });
          return rule;
        },
      },
    });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn("[wpt adapter] CSS parse failed:", e.message);
  }
  return rules;
}

// One lightningcss compound selector (an array of components) → our
// {tag, id, classes, specificity} or null on unsupported syntax.
function parseLcssSelector(compound) {
  if (!Array.isArray(compound)) return null;
  let tag = null;
  let id = null;
  const classes = new Set();
  let unsupported = false;
  for (const part of compound) {
    switch (part.type) {
      case "type":
        tag = (part.name || "").toLowerCase();
        break;
      case "id":
        id = part.name;
        break;
      case "class":
        classes.add(part.name);
        break;
      case "combinator":
      case "pseudo-class":
      case "pseudo-element":
      case "attribute":
      case "namespace":
      case "universal":
        // universal is technically supported (no tag constraint); the
        // others mark the rule as out-of-subset.
        if (part.type !== "universal") unsupported = true;
        break;
      default:
        break;
    }
  }
  if (unsupported) return null;
  const a = id ? 1 : 0;
  const b = classes.size;
  const c = tag ? 1 : 0;
  return { tag, id, classes, specificity: [a, b, c] };
}

// Does the selector match the box's tag/id/classes?
function selectorMatches(sel, box) {
  if (sel.tag && sel.tag !== box.tag) return false;
  if (sel.id && sel.id !== box.id) return false;
  for (const cls of sel.classes) if (!box.classes.has(cls)) return false;
  return true;
}

// CSS specificity comparator. Returns >0 if A > B.
function specificityCmp(a, b) {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

// ── box-tree build ────────────────────────────────────────────────────

// Convert hyphen-case CSS property names to camelCase. Vendor prefixes
// (-webkit-, -moz-) get dropped — we don't honor them. CSS custom
// properties (--foo) pass through unchanged, NOT camelCased.
function toCamel(prop) {
  if (prop.startsWith("--")) return prop;
  if (prop.startsWith("-")) {
    const cleaned = prop.replace(/^-[a-z]+-/, "");
    // The vendor-prefix regex didn't match anything — bail rather than
    // re-recurse on the same string (e.g. some odd "-x" name).
    if (cleaned === prop) return prop;
    return toCamel(cleaned);
  }
  return prop.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

// Inline `style="..."` parser. Returns { camelKey: value }.
function parseInlineStyle(str) {
  if (typeof str !== "string" || !str.trim()) return {};
  const out = {};
  for (const decl of str.split(";")) {
    const [name, ...rest] = decl.split(":");
    if (!name || rest.length === 0) continue;
    const prop = name.trim().toLowerCase();
    const value = rest.join(":").trim();
    if (!value) continue;
    out[prop] = value; // hyphen-case kept; cascade normalizes later.
  }
  return out;
}

// Collect all declarations applying to a box, in cascade order.
// Returns { camelKey: value }. Inline style wins; otherwise highest
// specificity then last source order. CSS shorthand properties get
// expanded to longhands here (once per matched declaration) so paint
// only sees longhand keys.
function expandShorthands(decls) {
  const out = {};
  for (const [name, value] of Object.entries(decls)) {
    const expander = SHORTHAND_EXPANDERS[name];
    if (expander) {
      const longhands = expander(value, name);
      if (longhands) {
        Object.assign(out, longhands);
        continue;
      }
    }
    out[name] = value;
  }
  return out;
}

function resolveStyle(box, rules) {
  const matched = [];
  for (const rule of rules) {
    if (rule.unsupported) continue;
    let best = null;
    for (const sel of rule.selectors) {
      if (selectorMatches(sel, box)) {
        if (!best || specificityCmp(sel.specificity, best) > 0) best = sel.specificity;
      }
    }
    if (best) matched.push({ specificity: best, sourceIndex: rule.sourceIndex, decls: rule.declarations });
  }
  matched.sort((a, b) => {
    const s = specificityCmp(a.specificity, b.specificity);
    return s !== 0 ? s : a.sourceIndex - b.sourceIndex;
  });
  const flat = {};
  for (const m of matched) Object.assign(flat, expandShorthands(m.decls));
  Object.assign(flat, expandShorthands(parseInlineStyle(box.inlineStyle)));
  // Convert keys to camelCase for the renderer.
  const out = {};
  for (const [k, v] of Object.entries(flat)) out[toCamel(k)] = v;
  return out;
}

// Walk every `<div>` descendant of `<body>`, building boxes. Returns
// the synthetic root with `.children` = top-level body divs. Skips
// non-div tags (the WPT instruction `<p>Test passes…</p>` is just
// dropped), but records `skipReason` on the returned object if we see
// any FOREIGN_TAGS — those tests need features we don't support.
export function buildBoxTree(html) {
  const dom = parseHtml(html);
  const css = collectStyleSheets(dom);
  const rules = parseStylesheet(css);

  // Text rendering is gated on the test opting into Ahem — either via
  // a `<link href="/fonts/ahem.css">` reference or a `font-family: Ahem`
  // declaration anywhere. Other tests either don't render text or use
  // Chromium's system default (which we can't replicate); capturing
  // their text would just add font-mismatch pixel diffs to cases that
  // were previously matching on their visual backgrounds alone.
  const usesAhem = /ahem/i.test(html);

  let foreign = null;
  let fuzzy = null;
  walk(dom, (n) => {
    if (FOREIGN_TAGS.has(n.tag) && !foreign) foreign = n.tag;
    // WPT fuzzy meta — `<meta name="fuzzy" content="maxDifference=A-B;
    // totalPixels=C-D">`. The upper bounds (B, D) are what we tolerate.
    if (n.tag === "meta" && n.attrs?.name === "fuzzy" && !fuzzy) {
      fuzzy = parseFuzzy(n.attrs.content);
    }
  });

  // Find body. WPT tests often omit <body> entirely; when the HTML
  // explicitly opens <html> (e.g. `<html class="reftest-wait">`),
  // HTMLRewriter preserves that wrapper, so the divs are at depth 2
  // (dom → html → divs) instead of depth 1. Descend into <html> in
  // that case so the body-level iteration below catches them.
  let body = null;
  walk(dom, (n) => {
    if (n.tag === "body" && !body) body = n;
  });
  if (!body) {
    const html = dom.children.find((c) => c && typeof c === "object" && c.tag === "html");
    body = html || dom;
  }

  const root = { style: {}, children: [] };

  function convert(node) {
    if (!node || typeof node === "string") return null;
    // div + every plain block/inline-block tag we know the test corpus
    // styles via CSS rules. We treat `<span>` / `<p>` / `<section>` /
    // <article>` / <header>` / <footer>` etc. as boxes; their CSS
    // selectors will pick up whatever style the test author intended
    // (display:block / inline-block / inline-flex / etc.). Tags in
    // FOREIGN_TAGS already flagged the test as unsupported above; the
    // skip list here is therefore narrow — just the structural ones we
    // explicitly drop (head/style/script/etc.) or `body`/`html`/`p`-with-
    // instructions which are pure prose containers we want to skip.
    if (DROP_AT_CONVERT.has(node.tag)) return null;
    const box = {
      tag: node.tag,
      id: node.attrs.id || null,
      classes: new Set((node.attrs.class || "").split(/\s+/).filter(Boolean)),
      inlineStyle: node.attrs.style || "",
    };
    const style = resolveStyle(box, rules);
    const children = [];
    const textChunks = [];
    let hasElementChild = false;
    for (const c of node.children) {
      if (typeof c === "string") {
        textChunks.push(c);
        continue;
      }
      const child = convert(c);
      if (child) {
        children.push(child);
        hasElementChild = true;
      }
    }
    // Capture text only when the element has NO element children — the
    // mixed-content (inline-formatting) case is out of scope, so any
    // text adjacent to elements gets dropped silently. The WPT prose
    // `<p>` instruction is hidden in the baseline via NORMALIZE_CSS
    // (`body > p { display: none }`), so we drop its text to keep the
    // layout matching: `<p>` stays a zero-size empty box. We also
    // gate on `usesAhem` (see top of buildBoxTree) — only tests that
    // explicitly opt into Ahem can have their text rendered correctly.
    let textProp = null;
    if (usesAhem && !hasElementChild && node.tag !== "p" && textChunks.length > 0) {
      const combined = textChunks.join("").replace(/\s+/g, " ").trim();
      if (combined.length > 0) textProp = combined;
    }
    const out = { style, children };
    if (textProp != null) out.text = textProp;
    return out;
  }
  for (const c of body.children) {
    const b = convert(c);
    if (b) root.children.push(b);
  }

  // CSS root-element background propagation (CSS-backgrounds-3 §2.11.2):
  // the <html> element's background paints the viewport canvas; if the
  // <html> background is absent the <body>'s background propagates
  // instead. resolveStyle picks up either's CSS rules + inline-style
  // declarations. The renderer reads viewportBackground off the box-tree
  // root and paints it BEHIND everything else.
  let htmlEl = null;
  let bodyEl = null;
  walk(dom, (n) => {
    if (n.tag === "html" && !htmlEl) htmlEl = n;
    if (n.tag === "body" && !bodyEl) bodyEl = n;
  });
  const viewportBackground = readPropagatedBackground(htmlEl, bodyEl);

  // Skip detection: any UNSUPPORTED_PROPS in any rule → mark.
  let skipReason = null;
  if (foreign) skipReason = `unsupported tag <${foreign}>`;
  if (!skipReason) {
    for (const rule of rules) {
      if (rule.unsupported && rule.selectors.length === 0) {
        skipReason = "selector combinator or pseudo not supported";
        break;
      }
      for (const [prop, value] of Object.entries(rule.declarations)) {
        if (UNSUPPORTED_PROPS.has(prop)) {
          skipReason = `property "${prop}" not supported`;
          break;
        }
        // pc-ui-canvas only paints `display: flex` / `display: grid`.
        // Anything else (block, inline, inline-block, inline-flex,
        // table-*, list-item, ...) falls outside the scope of this
        // renderer. No `display` declaration = default flex.
        if (prop === "display" && !isFlexOrGrid(value)) {
          skipReason = `display: ${displayLabel(value)} not supported`;
          break;
        }
      }
      if (skipReason) break;
    }
  }
  // Inline `style="display: block"` etc. also disqualifies the test —
  // sweep the body's element tree for an explicit display declaration
  // that isn't flex/grid.
  if (!skipReason) {
    walk(dom, (n) => {
      if (skipReason || !n.attrs?.style) return;
      const decls = parseInlineStyle(n.attrs.style);
      if ("display" in decls && !isFlexOrGridString(decls.display)) {
        skipReason = `display: ${decls.display} not supported`;
      }
    });
  }
  // Every box rendered must have a resolved `display: flex|grid`.
  // CSS's default for an unstyled element is block — pc-ui-canvas
  // doesn't model that. The renderer is intentionally narrow (flex +
  // grid only); the WPT corpus mostly uses block flow with explicit
  // widths/heights, which is visually equivalent to `flex-direction:
  // column` for stacked divs. So the adapter (NOT the renderer) fills
  // in a default `display: flex; flex-direction: column` on every box
  // that doesn't already declare one. Tests that DO declare display
  // get their value honored — and `display: flex|grid` accepted vs
  // anything else (block / inline*) still triggering the explicit-
  // value skip above.
  fillDefaultFlex(root);

  return { tree: root, viewport: { w: 800, h: 600 }, skipReason, fuzzy, viewportBackground };
}

// Walk the converted box tree; for every box without an explicit
// `display`, inject the adapter's default `display: flex`. Mirrors a
// runtime convention (pc-ui-canvas apps flex by default) but applied
// here at parse time so the rest of the pipeline always sees explicit
// declarations — no implicit-default behavior in the renderer.
function fillDefaultFlex(box) {
  if (!box || !Array.isArray(box.children)) return;
  for (const c of box.children) {
    if (c.style && !("display" in c.style)) {
      c.style.display = "flex";
      if (!("flexDirection" in c.style)) c.style.flexDirection = "column";
    }
    fillDefaultFlex(c);
  }
}

// pc-ui-canvas only models `display: flex` / `display: grid`. Other
// values (block, inline*, table-*, list-item, etc.) are skip-worthy.
// lightningcss types display as either a `{type: "keyword"}` for the
// single-keyword forms (e.g. `block`) or a `{type: "pair", outside,
// inside}` for two-keyword forms (e.g. `inline-block` → outside:
// "inline", inside: "flow-root").
function isFlexOrGrid(value) {
  if (value == null) return true; // no declaration = default flex
  if (typeof value === "string") return isFlexOrGridString(value);
  if (typeof value === "object") {
    if (value.type === "keyword") return value.value === "flex" || value.value === "grid";
    if (value.type === "pair") {
      const inside = value.inside?.type || value.inside;
      return value.outside === "block" && (inside === "flex" || inside === "grid");
    }
  }
  return false;
}

function isFlexOrGridString(s) {
  const v = String(s).trim().toLowerCase();
  return v === "flex" || v === "grid";
}

function displayLabel(value) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    if (value.type === "keyword") return value.value;
    if (value.type === "pair") {
      const inside = value.inside?.type || value.inside || "";
      return `${value.outside} ${inside}`.trim();
    }
  }
  return "?";
}

// Resolve the viewport's propagated background per CSS-backgrounds-3
// §2.11.2: the <html> root's `background-color` / `background-image`
// paints the canvas; if html doesn't have one, <body>'s does.
//
// Caveat: the discovery harness injects `html, body { margin:0; padding:0;
// background:white }` (NORMALIZE_CSS) before screenshot. That rule
// CLOBBERS test stylesheet rules that target html/body (same specificity,
// later source order) but LOSES to inline-style bg on html/body (inline
// has higher specificity than selectors). To match Chrome's baselines,
// we only propagate background from INLINE STYLE on html/body — sheet
// rules are dropped, matching the normalized capture.
function readPropagatedBackground(htmlEl, bodyEl) {
  function inlineBg(el) {
    if (!el || !el.attrs?.style) return null;
    const decl = parseInlineStyle(el.attrs.style);
    if (!decl) return null;
    const expanded = expandShorthands(decl);
    const out = {};
    if (expanded["background-color"] != null) out.color = expanded["background-color"];
    if (expanded["background-image"] != null) out.image = expanded["background-image"];
    return out.color != null || out.image != null ? out : null;
  }
  return inlineBg(htmlEl) || inlineBg(bodyEl);
}

// Parse the WPT `fuzzy` meta-content. Two forms in the corpus:
//   "maxDifference=A-B; totalPixels=C-D"
//   "A-B; C-D"  (shorthand, same order)
// We always take the upper bound of each range — that's the
// max-acceptable for the test. Returns { maxDelta, maxPixels } or null
// when the meta is malformed.
function parseFuzzy(content) {
  if (!content || typeof content !== "string") return null;
  const parts = content.split(";").map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  function bound(part) {
    // Strip optional "key=" prefix; accept N-M (take M) or a bare N
    // (use that as the single upper bound). WPT corpus uses both
    // forms — e.g. `maxDifference=1; totalPixels=0-5056`.
    const v = part.replace(/^[a-zA-Z]+=/, "");
    const range = v.match(/^\s*\d+\s*-\s*(\d+)\s*$/);
    if (range) return parseInt(range[1], 10);
    const single = v.match(/^\s*(\d+)\s*$/);
    if (single) return parseInt(single[1], 10);
    return null;
  }
  const maxDelta = bound(parts[0]);
  const maxPixels = bound(parts[1]);
  if (maxDelta == null || maxPixels == null) return null;
  return { maxDelta, maxPixels };
}
