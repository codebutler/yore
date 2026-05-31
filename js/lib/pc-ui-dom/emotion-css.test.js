// @ts-nocheck
// Emotion capability audit (Phase 0 of the pc-ui refactor).
//
// Confirms that the per-window emotion instance in `emotion-css.js`
// generates the rules we'll need across Phase 1+ widget porting:
//   - nested pseudo-selectors (&:hover, &:focus-visible, &[data-state])
//   - media queries (@media (max-width: ...))
//   - keyframes (via emotion's `keyframes` helper, surfaced from
//     createInstance) and inline `@keyframes` blocks
//   - descendant selectors (& .child)
//
// The bundled emotion needs `document` + a `container` element with
// `insertBefore` / `appendChild`. Bun's test runner has neither — so
// this file installs a minimal fake `document` + `style` element that
// just CAPTURES inserted CSS rules as strings, then asserts on those.
// Real browser behavior is exercised by the live app; this test
// pins the lib's output shape so future refactors don't silently lose
// capabilities the Phase 1 agents depend on.

import { test, expect, beforeAll } from "bun:test";

/** @type {string[]} Captured CSS rules across all sheets. */
let capturedRules;

/** Build a freshly-installed minimal DOM big enough for emotion's cache + sheet. */
function installFakeDom() {
  capturedRules = [];

  const makeNode = (tag) => {
    const node = {
      tag,
      _attrs: {},
      childNodes: [],
      parentNode: null,
      firstChild: null,
      get nextSibling() {
        const p = this.parentNode;
        if (!p) return null;
        const i = p.childNodes.indexOf(this);
        return p.childNodes[i + 1] || null;
      },
      setAttribute(name, value) {
        this._attrs[name] = String(value);
      },
      getAttribute(name) {
        return this._attrs[name];
      },
      appendChild(child) {
        child.parentNode = this;
        this.childNodes.push(child);
        this.firstChild = this.childNodes[0] || null;
        // emotion writes rules via appendChild(textNode) when NOT speedy.
        if (child.kind === "text" && this.tag === "style") capturedRules.push(child.data);
        return child;
      },
      insertBefore(child, before) {
        child.parentNode = this;
        if (!before) this.childNodes.push(child);
        else {
          const i = this.childNodes.indexOf(before);
          if (i < 0) this.childNodes.push(child);
          else this.childNodes.splice(i, 0, child);
        }
        this.firstChild = this.childNodes[0] || null;
        return child;
      },
      removeChild(child) {
        const i = this.childNodes.indexOf(child);
        if (i >= 0) this.childNodes.splice(i, 1);
        this.firstChild = this.childNodes[0] || null;
        child.parentNode = null;
        return child;
      },
    };
    if (tag === "style") {
      // emotion's speedy path calls `tag.sheet.insertRule(rule, idx)` —
      // bridge that into the same capture buffer.
      node.sheet = {
        cssRules: { length: 0 },
        insertRule(rule, _idx) {
          capturedRules.push(rule);
          this.cssRules.length += 1;
          return _idx ?? 0;
        },
      };
    }
    return node;
  };

  const text = (data) => ({ kind: "text", data, parentNode: null });

  globalThis.document = {
    head: makeNode("head"),
    styleSheets: [],
    createElement: (tag) => makeNode(String(tag).toLowerCase()),
    createTextNode: (s) => text(String(s ?? "")),
    querySelectorAll: () => [],
  };
}

let css;
let keyframesFn;
let instance;

beforeAll(async () => {
  installFakeDom();
  // Import the bundled emotion module directly — the import-map alias
  // (`emotion-css`) is browser/tsconfig-only; bun resolves the relative
  // path against the file system.
  const { createInstance } = await import("../../../vendor/emotion/emotion.mjs");
  instance = createInstance({ key: "pcui-test", container: globalThis.document.head });
  css = instance.css;
  keyframesFn = instance.keyframes;
});

// ── nested pseudo-selectors ───────────────────────────────────────────

test("&:hover nests as a real :hover rule keyed by the parent class", () => {
  capturedRules = [];
  const cls = css({
    padding: 8,
    "&:hover": { background: "red" },
  });
  const rules = capturedRules.join("\n");
  // Base rule includes padding.
  expect(rules).toContain(`.${cls}`);
  expect(rules).toContain("padding:8px");
  // Hover rule reuses the same class as the parent, suffixed with :hover.
  expect(rules).toMatch(new RegExp(`\\.${cls}:hover\\{[^}]*background:red`));
});

test("&:focus-visible nests as a real :focus-visible rule", () => {
  capturedRules = [];
  const cls = css({
    "&:focus-visible": { outline: "2px solid blue" },
  });
  const rules = capturedRules.join("\n");
  expect(rules).toMatch(new RegExp(`\\.${cls}:focus-visible\\{[^}]*outline:2px solid blue`));
});

test('&[data-state="active"] nests as an attribute selector', () => {
  capturedRules = [];
  const cls = css({
    background: "white",
    '&[data-state="active"]': { background: "yellow" },
  });
  const rules = capturedRules.join("\n");
  expect(rules).toContain(`.${cls}`);
  expect(rules).toContain("background:white");
  expect(rules).toMatch(
    new RegExp(`\\.${cls}\\[data-state="?active"?\\]\\{[^}]*background:yellow`),
  );
});

// ── media queries ─────────────────────────────────────────────────────

test("@media nests inside the class rule and re-targets the same class", () => {
  capturedRules = [];
  const cls = css({
    padding: 8,
    "@media (max-width: 600px)": { padding: 4 },
  });
  const rules = capturedRules.join("\n");
  // emotion emits the @media at the top level wrapping the class
  // selector — assert both halves end up in the output. (The space
  // inside `(max-width: 600px)` is preserved verbatim.)
  expect(rules).toContain("@media (max-width: 600px)");
  expect(rules).toMatch(new RegExp(`\\.${cls}\\{[^}]*padding:4px`));
});

// ── descendant selectors ──────────────────────────────────────────────

test("& .child nests as a real descendant selector", () => {
  capturedRules = [];
  const cls = css({
    "& .child": { color: "purple" },
  });
  const rules = capturedRules.join("\n");
  expect(rules).toMatch(new RegExp(`\\.${cls} \\.child\\{[^}]*color:purple`));
});

test("& > .direct nests as a direct child combinator", () => {
  capturedRules = [];
  const cls = css({
    "& > .direct": { color: "teal" },
  });
  const rules = capturedRules.join("\n");
  expect(rules).toMatch(new RegExp(`\\.${cls}>\\.direct\\{[^}]*color:teal`));
});

// ── keyframes helpers ─────────────────────────────────────────────────

test("instance.keyframes(...) emits a real @keyframes block and returns the animation name", () => {
  capturedRules = [];
  const animName = keyframesFn({
    from: { opacity: 0 },
    to: { opacity: 1 },
  });
  const rules = capturedRules.join("\n");
  // emotion returns "animation-<hash>" — the name we'd hand to
  // `animation: <name> 1s linear` in another style object.
  expect(animName).toMatch(/^animation-/);
  expect(rules).toContain(`@keyframes ${animName}`);
  expect(rules).toContain("opacity:0");
  expect(rules).toContain("opacity:1");
});

test("inline @keyframes inside a css() object emits a top-level @keyframes rule", () => {
  // This is the alternative pattern — useful when you want the
  // animation name to be deterministic / shared across components.
  capturedRules = [];
  const cls = css({
    "@keyframes pcui-test-spin": {
      from: { transform: "rotate(0deg)" },
      to: { transform: "rotate(360deg)" },
    },
    animation: "pcui-test-spin 1s linear infinite",
  });
  const rules = capturedRules.join("\n");
  expect(rules).toContain("@keyframes pcui-test-spin");
  expect(rules).toContain("animation:pcui-test-spin 1s linear infinite");
  expect(rules).toContain(`.${cls}`);
});

// ── round-trip determinism ────────────────────────────────────────────

test("same style object → same class name (deduped via hash)", () => {
  const a = css({ color: "red", padding: 4 });
  const b = css({ color: "red", padding: 4 });
  expect(a).toBe(b);
});

test("different style objects → different class names", () => {
  const a = css({ color: "red" });
  const b = css({ color: "blue" });
  expect(a).not.toBe(b);
});
