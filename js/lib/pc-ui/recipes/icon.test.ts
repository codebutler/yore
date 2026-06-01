// Carried from branch claude/jolly-sagan-aH8AO (js/lib/pc-ui-recipes/icon.test.js).
import { test, expect } from "bun:test";
import { resolveIconUrl, resolveIconClass } from "./icon.ts";

// ── resolveIconUrl ────────────────────────────────────────────────────

test("resolveIconUrl: bare name defaults to pixelarticons", () => {
  expect(resolveIconUrl("close")).toBe("img/icons/pixelarticons/close.svg");
});

test("resolveIconUrl: alias resolves to non-default set/path", () => {
  expect(resolveIconUrl("shuffle-hn")).toBe("img/icons/hackernoon/regular/shuffle.svg");
  expect(resolveIconUrl("px-shuffle-hn")).toBe("img/icons/hackernoon/regular/shuffle.svg");
  expect(resolveIconUrl("volume-x")).toBe("img/icons/pixelarticons/v1/volume-x.svg");
  expect(resolveIconUrl("eject")).toBe("img/icons/pc/eject.svg");
  expect(resolveIconUrl("trash")).toBe("img/icons/hackernoon/regular/trash.svg");
});

test("resolveIconUrl: strips px- prefix", () => {
  expect(resolveIconUrl("px-close")).toBe("img/icons/pixelarticons/close.svg");
});

test("resolveIconUrl: explicit set with colon prefix", () => {
  expect(resolveIconUrl("hackernoon/regular:shuffle")).toBe(
    "img/icons/hackernoon/regular/shuffle.svg",
  );
});

test("resolveIconUrl: in-house pc/ set", () => {
  expect(resolveIconUrl("pc:play-solid")).toBe("img/icons/pc/play-solid.svg");
});

test("resolveIconUrl: pixelarticons/v1 nested set", () => {
  expect(resolveIconUrl("pixelarticons/v1:percent")).toBe("img/icons/pixelarticons/v1/percent.svg");
});

test("resolveIconUrl: relative URL passes through", () => {
  expect(resolveIconUrl("./img/icons/foo.svg")).toBe("./img/icons/foo.svg");
  expect(resolveIconUrl("../foo.svg")).toBe("../foo.svg");
});

test("resolveIconUrl: absolute URL passes through", () => {
  expect(resolveIconUrl("/static/icons/foo.svg")).toBe("/static/icons/foo.svg");
});

test("resolveIconUrl: http(s)/data URL passes through", () => {
  expect(resolveIconUrl("https://example.com/x.svg")).toBe("https://example.com/x.svg");
  expect(resolveIconUrl("data:image/svg+xml,...")).toBe("data:image/svg+xml,...");
});

test("resolveIconUrl: invalid input → null", () => {
  expect(resolveIconUrl("")).toBe(null);
  expect(resolveIconUrl(null)).toBe(null);
  expect(resolveIconUrl(undefined)).toBe(null);
  expect(resolveIconUrl(42)).toBe(null);
});

test("resolveIconUrl: custom iconBase override", () => {
  expect(resolveIconUrl("close", { iconBase: "/cdn/v1" })).toBe("/cdn/v1/pixelarticons/close.svg");
});

test("resolveIconUrl: empty file portion after set prefix → null", () => {
  expect(resolveIconUrl("pc:")).toBe(null);
});

test("resolveIconUrl: unmasked names (no --icon in v1) → null (solid square)", () => {
  // v1's css/icons.css has NO .px-file rule, so the empty mask paints the full
  // currentColor box. The resolver returns null so the Icon emits no mask.
  expect(resolveIconUrl("file")).toBe(null);
  expect(resolveIconUrl("px-file")).toBe(null);
  // A real glyph that DOES exist stays resolvable.
  expect(resolveIconUrl("file-text")).toBe("img/icons/pixelarticons/file-text.svg");
});

// ── resolveIconClass ──────────────────────────────────────────────────

test("resolveIconClass: bare name adds px- prefix", () => {
  expect(resolveIconClass("close")).toBe("px-close");
});

test("resolveIconClass: px- prefix preserved", () => {
  expect(resolveIconClass("px-close")).toBe("px-close");
});

test("resolveIconClass: set prefix dropped (icons.css is a flat namespace)", () => {
  expect(resolveIconClass("hackernoon/regular:shuffle")).toBe("px-shuffle");
  expect(resolveIconClass("pc:play-solid")).toBe("px-play-solid");
});

test("resolveIconClass: URL input → null (caller falls back to <img>)", () => {
  expect(resolveIconClass("./foo.svg")).toBe(null);
  expect(resolveIconClass("https://x/y.svg")).toBe(null);
  expect(resolveIconClass("/abs.svg")).toBe(null);
});

test("resolveIconClass: invalid input → null", () => {
  expect(resolveIconClass("")).toBe(null);
  expect(resolveIconClass(null)).toBe(null);
});
