// Unit coverage for style-rule.ts's PURE half — cssText/hashRule/
// keyframesText/LAYER_ORDER. Deliberately does not touch styleRule/
// styleSheet (the DOM half) — bun has no CSSStyleSheet, and this file must
// import cleanly headless per CLAUDE.md's bun-test rule.

import { test, expect } from "bun:test";
import {
  cssText,
  hashRule,
  keyframesText,
  keyframesRegisteredName,
  splitKeyframesRules,
  transitionValue,
  LAYER_ORDER,
} from "../platform/renderer/dom/style-rule.ts";

test("cssText: plain properties serialize as flat declarations", () => {
  const css = cssText(".foo", { color: "red", "font-size": "13px" });
  expect(css).toBe(".foo{color:red;font-size:13px;}");
});

test("cssText: camelCase keys convert to kebab-case", () => {
  const css = cssText(".foo", { borderLeft: "1px solid red", fontSize: 13 });
  expect(css).toBe(".foo{border-left:1px solid red;font-size:13;}");
});

test("cssText: & nesting resolves pseudo-selectors relative to the selector", () => {
  const css = cssText(".foo", {
    color: "red",
    "&:hover": { color: "blue" },
    "&:focus-visible": { outline: "2px solid blue" },
  });
  expect(css).toBe(
    ".foo{color:red;}.foo:hover{color:blue;}.foo:focus-visible{outline:2px solid blue;}",
  );
});

test("cssText: & nesting resolves compound/structural selectors (::before, .class)", () => {
  const css = cssText(".foo", {
    "&::before": { content: '""', position: "absolute" },
    "&.bar::before": { inset: "0" },
  });
  expect(css).toBe('.foo::before{content:"";position:absolute;}.foo.bar::before{inset:0;}');
});

test("cssText: structural scrollbar overrides preserve important precedence", () => {
  const css = cssText(".foo", {
    "&::-webkit-scrollbar": {
      width: "10px !important",
      height: "10px !important",
    },
  });
  expect(css).toBe(".foo::-webkit-scrollbar{width:10px!important;height:10px!important;}");
});

test("cssText: @media wraps its declarations, scoped to the selector", () => {
  // display:flex round-trips through the vendored prefixer middleware (part
  // of the mandated pipeline), so the flex line grows -webkit-/-ms- prefixes.
  const css = cssText(".foo", {
    display: "flex",
    "@media (max-width: 600px)": { display: "block" },
  });
  expect(css).toBe(
    ".foo{display:-webkit-box;display:-webkit-flex;display:-ms-flexbox;display:flex;}" +
      "@media (max-width: 600px){.foo{display:block;}}",
  );
});

test("cssText: nested objects can nest further (compound pseudo chains)", () => {
  const css = cssText(".foo", {
    "&:hover": { color: "blue", "&::before": { opacity: 1 } },
  });
  expect(css).toBe(".foo:hover{color:blue;}.foo:hover::before{opacity:1;}");
});

test("hashRule: stable for identical input", () => {
  const a = hashRule(".foo{color:red;}");
  const b = hashRule(".foo{color:red;}");
  expect(a).toBe(b);
});

test("hashRule: different input produces a different hash (no accidental collision for these cases)", () => {
  const a = hashRule(".foo{color:red;}");
  const b = hashRule(".foo{color:blue;}");
  expect(a).not.toBe(b);
});

test("hashRule: returns a lowercase base36 token with no separators", () => {
  const h = hashRule("anything at all, really");
  expect(h).toMatch(/^[0-9a-z]+$/);
});

test("keyframesText: typed frame objects serialize to a real @keyframes block", () => {
  // The prefixer middleware unconditionally duplicates @keyframes into an
  // @-webkit-keyframes twin (stylis's KEYFRAMES case in Middleware.js) —
  // opacity itself has no vendor-prefix expansion, so the frame bodies are
  // otherwise untouched.
  const css = keyframesText("spin", {
    "0%": { opacity: 0 },
    "100%": { opacity: 1 },
  });
  expect(css).toBe(
    "@-webkit-keyframes spin{0%{opacity:0;}100%{opacity:1;}}" +
      "@keyframes spin{0%{opacity:0;}100%{opacity:1;}}",
  );
});

test("keyframesText: supports from/to keyword selectors", () => {
  const css = keyframesText("fade", {
    from: { opacity: 0 },
    to: { opacity: 1 },
  });
  expect(css).toBe(
    "@-webkit-keyframes fade{from{opacity:0;}to{opacity:1;}}@keyframes fade{from{opacity:0;}to{opacity:1;}}",
  );
});

test("LAYER_ORDER: fixed priority scheme apps depend on", () => {
  expect(LAYER_ORDER).toEqual([
    "base",
    "groupHover",
    "hover",
    "press",
    "selected",
    "focusWithin",
    "focus",
  ]);
});

test("splitKeyframesRules: splits the webkit-prefixed and standard @keyframes rules", () => {
  const css = keyframesText("spin", { "0%": { opacity: 0 }, "100%": { opacity: 1 } });
  const [webkit, standard] = splitKeyframesRules(css);
  expect(webkit).toBe("@-webkit-keyframes spin{0%{opacity:0;}100%{opacity:1;}}");
  expect(standard).toBe("@keyframes spin{0%{opacity:0;}100%{opacity:1;}}");
  expect(webkit + standard).toBe(css);
});

test("splitKeyframesRules: throws if no unprefixed @keyframes rule is present", () => {
  expect(() => splitKeyframesRules("@-webkit-keyframes spin{0%{opacity:0;}}")).toThrow();
});

test("keyframesRegisteredName: stable for the same name + frames", () => {
  const frames = { "0%": { opacity: 0 }, "100%": { opacity: 1 } };
  const a = keyframesRegisteredName("fade", frames);
  const b = keyframesRegisteredName("fade", frames);
  expect(a).toBe(b);
});

test("keyframesRegisteredName: different frames under the same name produce a different registered name", () => {
  const a = keyframesRegisteredName("fade", { "0%": { opacity: 0 }, "100%": { opacity: 1 } });
  const b = keyframesRegisteredName("fade", { "0%": { opacity: 0 }, "100%": { opacity: 0.5 } });
  expect(a).not.toBe(b);
});

test("keyframesRegisteredName: sanitizes unsafe characters out of the caller name", () => {
  const name = keyframesRegisteredName("tk throbber/spin!", { "0%": { opacity: 0 } });
  expect(name).toMatch(/^yore-tk-throbber-spin--[0-9a-z]+$/);
});

test("keyframesRegisteredName: is prefixed with yore- and ends in a base36 hash", () => {
  const name = keyframesRegisteredName("spin", { "0%": { opacity: 0 } });
  expect(name).toMatch(/^yore-spin-[0-9a-z]+$/);
});

test("transitionValue: single property emits one clause", () => {
  expect(transitionValue("opacity", 200, "ease")).toBe("opacity 200ms ease");
});

test("transitionValue: comma-separated properties emit one clause each", () => {
  expect(transitionValue("opacity, transform", 150, "ease-out")).toBe(
    "opacity 150ms ease-out, transform 150ms ease-out",
  );
});

test("transitionValue: trims whitespace around each property name", () => {
  expect(transitionValue(" opacity ,  transform ", 100, "linear")).toBe(
    "opacity 100ms linear, transform 100ms linear",
  );
});

test("style-rule.ts imports cleanly headless (no DOM at module load)", () => {
  // If importing this module executed `new CSSStyleSheet()` or touched
  // `document` at the top level, bun (no DOM globals) would already have
  // thrown before this test file's first assertion ran.
  expect(typeof cssText).toBe("function");
});
