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

import { parse as cssParse, generate as cssGenerate } from "css-tree";
import { expandBackgroundShorthand } from "../../js/lib/pc-ui-canvas/css-parse.js";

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
  "position", // we have no abs/relative positioning
  "top",
  "right",
  "bottom",
  "left",
  "float",
  "clear",
  "transform",
  "margin", // we'd need block-flow margins; out of scope
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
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
      // Only keep <style>/<script> body text; that's the only content
      // we actually consume downstream.
      const top = stack[stack.length - 1];
      if (top.tag === "style" || top.tag === "script") {
        // Chunks accumulate as separate string children — collectStyleSheets
        // joins them.
        top.children.push(t.text);
      }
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

// Parse a CSS source via css-tree into the rule list we use for
// matching. Each entry:
//   { selectors: [{tag, id, classes:Set, specificity:[a,b,c]}],
//     declarations: { propName: value },
//     sourceIndex }
//
// Selector grammar supported: tag (`div`), id (`#x`), class (`.y`),
// compound (`div#x.y`). Combinators and pseudo-classes mark the rule
// as `unsupported: true` — we still extract its declarations for
// skip-detection, but don't apply them.
export function parseStylesheet(css) {
  const ast = cssParse(css, { positions: false });
  const rules = [];
  let sourceIndex = 0;
  walkAst(ast, (node) => {
    if (node.type === "Rule") {
      const decls = {};
      let unsupported = false;
      node.block?.children?.forEach((child) => {
        if (child.type === "Declaration") {
          // value's AST → raw text via reconstruction. css-tree emits
          // an unstringified subtree; the easiest path is to read
          // raw `value.value` if present, or rebuild.
          decls[child.property.toLowerCase()] = cssGenerate(child.value).trim();
        }
      });
      const sels = [];
      node.prelude?.children?.forEach((sel) => {
        const parsed = parseSelector(sel);
        if (!parsed) {
          unsupported = true;
          return;
        }
        sels.push(parsed);
      });
      rules.push({
        selectors: sels,
        declarations: decls,
        sourceIndex: sourceIndex++,
        unsupported,
      });
    }
  });
  return rules;
}

function walkAst(node, fn) {
  if (!node) return;
  fn(node);
  if (Array.isArray(node.children)) {
    for (const c of node.children) walkAst(c, fn);
  } else if (node.children?.forEach) {
    // css-tree's List
    node.children.forEach((c) => walkAst(c, fn));
  }
  if (node.block) walkAst(node.block, fn);
  if (node.prelude) walkAst(node.prelude, fn);
}

// Parse one selector AST node into { tag, id, classes:Set, specificity }
// or null if it uses unsupported syntax (combinator, pseudo, attr).
function parseSelector(node) {
  if (node.type !== "Selector") return null;
  let tag = null;
  let id = null;
  const classes = new Set();
  let unsupported = false;
  node.children?.forEach((part) => {
    switch (part.type) {
      case "TypeSelector":
        tag = part.name.toLowerCase();
        break;
      case "IdSelector":
        id = part.name;
        break;
      case "ClassSelector":
        classes.add(part.name);
        break;
      case "Combinator":
      case "PseudoClassSelector":
      case "PseudoElementSelector":
      case "AttributeSelector":
      case "NestingSelector":
        unsupported = true;
        break;
      default:
        // Universal selector, etc. — treat as tag-wildcard (no tag).
        break;
    }
  });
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

  let foreign = null;
  walk(dom, (n) => {
    if (FOREIGN_TAGS.has(n.tag) && !foreign) foreign = n.tag;
  });

  // Find body.
  let body = null;
  walk(dom, (n) => {
    if (n.tag === "body" && !body) body = n;
  });
  if (!body) body = dom;

  const root = { style: {}, children: [] };

  function convert(node) {
    if (!node || typeof node === "string") return null;
    if (node.tag !== "div") return null;
    const box = {
      tag: node.tag,
      id: node.attrs.id || null,
      classes: new Set((node.attrs.class || "").split(/\s+/).filter(Boolean)),
      inlineStyle: node.attrs.style || "",
    };
    const style = resolveStyle(box, rules);
    const children = [];
    for (const c of node.children) {
      const child = convert(c);
      if (child) children.push(child);
    }
    return { style, children };
  }
  for (const c of body.children) {
    const b = convert(c);
    if (b) root.children.push(b);
  }

  // Skip detection: any UNSUPPORTED_PROPS in any rule → mark.
  let skipReason = null;
  if (foreign) skipReason = `unsupported tag <${foreign}>`;
  if (!skipReason) {
    for (const rule of rules) {
      if (rule.unsupported && rule.selectors.length === 0) {
        skipReason = "selector combinator or pseudo not supported";
        break;
      }
      for (const prop of Object.keys(rule.declarations)) {
        if (UNSUPPORTED_PROPS.has(prop)) {
          skipReason = `property "${prop}" not supported`;
          break;
        }
      }
      if (skipReason) break;
    }
  }

  return { tree: root, viewport: { w: 800, h: 600 }, skipReason };
}
