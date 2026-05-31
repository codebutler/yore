// @ts-nocheck
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { extractIcon, fitContain } from "./svg-icon.js";

const repoRoot = new URL("../../../", import.meta.url).pathname;
const readIcon = (rel) => readFileSync(`${repoRoot}img/icons/${rel}`, "utf8");

// ── extractIcon: synthetic inputs ─────────────────────────────────────

test("extractIcon: null / empty input returns null", () => {
  expect(extractIcon(null)).toBe(null);
  expect(extractIcon(undefined)).toBe(null);
  expect(extractIcon("")).toBe(null);
  expect(extractIcon(123)).toBe(null);
});

test("extractIcon: parses viewBox", () => {
  const out = extractIcon(`<svg viewBox="0 0 32 32"><path d="M0 0L32 32"/></svg>`);
  expect(out.viewBox).toEqual({ x: 0, y: 0, w: 32, h: 32 });
  expect(out.paths).toEqual(["M0 0L32 32"]);
});

test("extractIcon: viewBox accepts commas + offset origin", () => {
  const out = extractIcon(`<svg viewBox="-4 -4 33,33"><path d="M0 0"/></svg>`);
  expect(out.viewBox).toEqual({ x: -4, y: -4, w: 33, h: 33 });
});

test("extractIcon: missing viewBox defaults to 24x24", () => {
  const out = extractIcon(`<svg><path d="M0 0"/></svg>`);
  expect(out.viewBox).toEqual({ x: 0, y: 0, w: 24, h: 24 });
});

test("extractIcon: collects multiple <path> elements in source order", () => {
  const out = extractIcon(
    `<svg viewBox="0 0 24 24"><path d="M1 1"/><path d="M2 2"/><path d="M3 3"/></svg>`,
  );
  expect(out.paths).toEqual(["M1 1", "M2 2", "M3 3"]);
});

test("extractIcon: ignores empty d attribute", () => {
  const out = extractIcon(`<svg><path d=""/><path d="   "/><path d="M0 0"/></svg>`);
  expect(out.paths).toEqual(["M0 0"]);
});

test("extractIcon: converts <polygon> to path-d", () => {
  const out = extractIcon(`<svg viewBox="0 0 24 24"><polygon points="0 0 10 0 10 10"/></svg>`);
  // element-to-path emits an M followed by L commands and closes the polygon
  expect(out.paths.length).toBe(1);
  expect(out.paths[0]).toMatch(/^M0/);
  expect(out.paths[0]).toMatch(/[Zz]$/);
});

test("extractIcon: converts <polyline> to path-d (open path)", () => {
  const out = extractIcon(`<svg viewBox="0 0 24 24"><polyline points="0 0 10 0"/></svg>`);
  expect(out.paths.length).toBe(1);
  expect(out.paths[0]).not.toMatch(/[Zz]$/);
});

test("extractIcon: converts <rect> to path-d", () => {
  const out = extractIcon(
    `<svg viewBox="0 0 24 24"><rect x="4" y="5" width="10" height="6"/></svg>`,
  );
  expect(out.paths.length).toBe(1);
  expect(out.paths[0]).toMatch(/^M/);
});

test("extractIcon: converts <circle> to path-d", () => {
  const out = extractIcon(`<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="6"/></svg>`);
  expect(out.paths.length).toBe(1);
  // Round-trip via two arcs (A commands).
  expect(out.paths[0]).toMatch(/A/);
});

test("extractIcon: converts <ellipse> to path-d", () => {
  const out = extractIcon(
    `<svg viewBox="0 0 24 24"><ellipse cx="12" cy="12" rx="6" ry="3"/></svg>`,
  );
  expect(out.paths.length).toBe(1);
  expect(out.paths[0]).toMatch(/A/);
});

test("extractIcon: skips elements we don't render (text, defs, gradients)", () => {
  const out = extractIcon(
    `<svg viewBox="0 0 24 24">
       <defs><linearGradient id="g"><stop/></linearGradient></defs>
       <text x="0" y="0">hi</text>
       <path d="M0 0"/>
     </svg>`,
  );
  expect(out.paths).toEqual(["M0 0"]);
});

test("extractIcon: walks nested <g> groups", () => {
  const out = extractIcon(
    `<svg viewBox="0 0 24 24"><g><g><path d="M1 1"/></g><path d="M2 2"/></g></svg>`,
  );
  expect(out.paths).toEqual(["M1 1", "M2 2"]);
});

test("extractIcon: malformed shape attrs are skipped, valid siblings survive", () => {
  // A polygon with no points + a valid path: the polygon yields no
  // useful d; the path should still come through.
  const out = extractIcon(`<svg><polygon points=""/><path d="M5 5"/></svg>`);
  expect(out.paths).toEqual(["M5 5"]);
});

// ── extractIcon: real icons from the repo ─────────────────────────────

test("extractIcon: pixelarticons/close.svg (single <path>)", () => {
  const out = extractIcon(readIcon("pixelarticons/close.svg"));
  expect(out.viewBox).toEqual({ x: 0, y: 0, w: 24, h: 24 });
  expect(out.paths.length).toBe(1);
  expect(out.paths[0]).toMatch(/^M7 19/);
});

test("extractIcon: pixelarticons/check.svg (single <path>, currentColor fill)", () => {
  const out = extractIcon(readIcon("pixelarticons/check.svg"));
  expect(out.paths.length).toBe(1);
});

test("extractIcon: pixelarticons/plus.svg + minus.svg roundtrip", () => {
  const plus = extractIcon(readIcon("pixelarticons/plus.svg"));
  const minus = extractIcon(readIcon("pixelarticons/minus.svg"));
  expect(plus.paths.length).toBe(1);
  expect(minus.paths.length).toBe(1);
});

test("extractIcon: pixelarticons/algorithm.svg (multi-path)", () => {
  const out = extractIcon(readIcon("pixelarticons/algorithm.svg"));
  expect(out.paths.length).toBe(7);
});

test("extractIcon: hackernoon shuffle.svg (multi-polygon)", () => {
  const out = extractIcon(readIcon("hackernoon/regular/shuffle.svg"));
  expect(out.viewBox).toEqual({ x: 0, y: 0, w: 24, h: 24 });
  expect(out.paths.length).toBe(3);
  // Each polygon path starts with M and is closed.
  for (const p of out.paths) {
    expect(p).toMatch(/^M/);
    expect(p).toMatch(/[Zz]$/);
  }
});

test("extractIcon: pc/play-solid.svg (offset viewBox)", () => {
  const out = extractIcon(readIcon("pc/play-solid.svg"));
  // pc/play-solid.svg uses `viewBox="-4.5 -4.5 33 33"` for transport-bar padding.
  expect(out.viewBox).toEqual({ x: -4.5, y: -4.5, w: 33, h: 33 });
  expect(out.paths.length).toBe(1);
});

// ── fitContain ────────────────────────────────────────────────────────

test("fitContain: square viewBox into square box → scale 1, no offset", () => {
  const f = fitContain({ x: 0, y: 0, w: 24, h: 24 }, 24, 24);
  expect(f.scale).toBe(1);
  expect(f.dx).toBe(0);
  expect(f.dy).toBe(0);
});

test("fitContain: square viewBox into 2x box → scale 2", () => {
  const f = fitContain({ x: 0, y: 0, w: 24, h: 24 }, 48, 48);
  expect(f.scale).toBe(2);
  expect(f.dx).toBe(0);
  expect(f.dy).toBe(0);
});

test("fitContain: square viewBox into wide box → centered horizontally", () => {
  const f = fitContain({ x: 0, y: 0, w: 24, h: 24 }, 48, 24);
  expect(f.scale).toBe(1);
  expect(f.dx).toBe(12);
  expect(f.dy).toBe(0);
});

test("fitContain: square viewBox into tall box → centered vertically", () => {
  const f = fitContain({ x: 0, y: 0, w: 24, h: 24 }, 24, 48);
  expect(f.scale).toBe(1);
  expect(f.dx).toBe(0);
  expect(f.dy).toBe(12);
});

test("fitContain: offset viewBox compensates so origin lands correctly", () => {
  const f = fitContain({ x: -4, y: -4, w: 32, h: 32 }, 32, 32);
  expect(f.scale).toBe(1);
  // viewBox.x*scale = -4; subtract that from the centered translate (0) → +4
  expect(f.dx).toBe(4);
  expect(f.dy).toBe(4);
});
