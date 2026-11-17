import { z } from "zod";
import { compareCalculatorGeometry } from "./compare-calculator-geometry.mjs";
import { loadCalculatorHost, renderCalculatorScenario } from "../render-calc.mjs";
import domGeometry from "./fixtures/calculator-dom.json";
import { beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";

// Scenarios run in this process and reuse one compiled CanvasKit. Spawning a
// fresh `bun` per scenario cold-started the renderer at 2–4s and tripped bun's
// 5s default whenever the runner was busy: the child was killed and `status`
// came back null. Sharing the host removes that race; the assertions are unchanged.
//
// The shared host's one-time cost (CanvasKit's wasm compile plus the font
// reads) is paid here, not inside the first scenario: on CI's 2-vCPU runner
// the warm scenarios take ~2.5s, and cold start on top pushed whichever ran
// first past 5s. Only this hook gets the long timeout.
beforeAll(async () => {
  await loadCalculatorHost();
}, 60_000);

const rectangleSchema = z.looseObject({
  left: z.number(),
  top: z.number(),
  right: z.number(),
  bottom: z.number(),
  width: z.number(),
  height: z.number(),
});
const resultSchema = z.looseObject({
  browserGlobals: z.boolean(),
  hostState: z.looseObject({ closed: z.boolean(), minimized: z.boolean() }),
  display: z.string(),
  theme: z.string(),
  nodes: z.array(
    z.looseObject({
      kind: z.string(),
      text: z.string().nullable().optional(),
      rect: rectangleSchema,
    }),
  ),
  trace: z.array(
    z.looseObject({
      type: z.string(),
      intent: z.looseObject({ type: z.string() }).optional(),
      display: z.string().optional(),
      name: z.string().optional(),
    }),
  ),
});
function readResult(path: string) {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  return resultSchema.parse(parsed);
}

// A retained RGBA8 window image adds one premultiply/composite rounding
// boundary. Permit one RGB code value, while keeping alpha exact.
function expectCompositedPixel(actual: ArrayLike<number>, expected: readonly number[]): void {
  for (let channel = 0; channel < 3; channel++)
    expect(Math.abs(actual[channel] - expected[channel])).toBeLessThanOrEqual(1);
  expect(actual[3]).toBe(expected[3]);
}

// Whole glyph edges may accumulate five code values across nested alpha layers
// when the adaptive cache switches between direct and retained paint.
function sameCompositedPixel(a: Buffer, b: Buffer): boolean {
  return a[3] === b[3] && [0, 1, 2].every((i) => Math.abs(a[i] - b[i]) <= 5);
}

test("isolated host handles real frame-control clicks and renders visibility transitions", async () => {
  const out = mkdtempSync(join(tmpdir(), "yore-frame-policy-"));
  try {
    await renderCalculatorScenario({ out, scenario: "frame" });
    const result = readResult(join(out, "result.json"));
    expect(result.browserGlobals).toBe(false);
    expect(result.hostState).toEqual({ closed: false, minimized: false });
    expect(
      result.trace
        .filter((sample) => sample.type === "frame-intent")
        .map((sample) => sample.intent?.type),
    ).toEqual(["collapse", "collapse", "minimize", "close"]);
    const initial = PNG.sync.read(readFileSync(join(out, "initial.png")));
    const inactive = PNG.sync.read(readFileSync(join(out, "inactive.png")));
    expect(inactive.data.equals(initial.data)).toBe(false);
    // The accepted inactive frame applies 0.92 opacity to its complete surface.
    // Sample a key-face interior so neither text nor borders affect the blend.
    const seven = result.nodes.find((node) => node.kind === "button" && node.text === "7");
    const keyX = Math.floor(seven.rect.left) + 16 + 5;
    const keyY = Math.floor(seven.rect.top) + 16 + 5;
    const keyIndex = (keyY * initial.width + keyX) * 4;
    const activeKey = [...initial.data.subarray(keyIndex, keyIndex + 4)];
    const hostBackground = [...initial.data.subarray(0, 4)];
    expectCompositedPixel(inactive.data.subarray(keyIndex, keyIndex + 4), [
      ...activeKey
        .slice(0, 3)
        .map((channel, index) => Math.round(channel * 0.92 + hostBackground[index] * 0.08)),
      255,
    ]);
    for (const [name, kind] of [
      ["closed-hover", "window-close"],
      ["minimized-hover", "window-minimize"],
      ["collapsed-hover", "window-collapse"],
    ]) {
      const hover = PNG.sync.read(readFileSync(join(out, `${String(name)}.png`)));
      const node = result.nodes.find((node) => node.kind === kind);
      let changed = 0;
      for (let y = 0; y < initial.height; y++)
        for (let x = 0; x < initial.width; x++) {
          const i = (y * initial.width + x) * 4;
          if (sameCompositedPixel(hover.data.subarray(i, i + 4), initial.data.subarray(i, i + 4)))
            continue;
          changed++;
          expect(x).toBeGreaterThanOrEqual(node.rect.left + 16);
          expect(x).toBeLessThan(node.rect.right + 16);
          expect(y).toBeGreaterThanOrEqual(node.rect.top + 16);
          expect(y).toBeLessThan(node.rect.bottom + 16);
        }
      expect(changed).toBeGreaterThan(0);
    }
    for (const name of ["closed", "minimized"]) {
      const hidden = PNG.sync.read(readFileSync(join(out, `${name}.png`)));
      const restored = PNG.sync.read(readFileSync(join(out, `${name}-restored.png`)));
      const hovered = PNG.sync.read(readFileSync(join(out, `${name}-hover.png`)));
      expect(hidden.data.equals(initial.data)).toBe(false);
      // Hidden means a cleared surface, not an invisible logical flag over stale pixels.
      const background = hidden.data.subarray(0, 4);
      let uniform = true;
      for (let i = 0; i < hidden.data.length; i += 4)
        if (!hidden.data.subarray(i, i + 4).equals(background)) uniform = false;
      expect(uniform).toBe(true);
      expect(restored.width).toBe(initial.width);
      expect(restored.height).toBe(initial.height);
      // The pointer remains over the initiating frame control. Restoration
      // must reproduce that complete pre-transition frame, including hover.
      for (let i = 0; i < restored.data.length; i += 4)
        expect(
          sameCompositedPixel(restored.data.subarray(i, i + 4), hovered.data.subarray(i, i + 4)),
        ).toBe(true);
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("light and dark CPU hosts share logical geometry at different backing scales", async () => {
  const out = mkdtempSync(join(tmpdir(), "yore-theme-render-"));
  try {
    const results = [];
    for (const [theme, scale, background] of [
      ["light", "1", [242, 246, 250, 255]],
      ["dark", "2", [21, 30, 44, 255]],
    ] as const) {
      const directory = join(out, theme);
      await renderCalculatorScenario({
        out: directory,
        theme,
        scale: Number(scale),
        scenario: "keyboard",
      });
      const result = readResult(join(directory, "result.json"));
      expect(result.display).toBe("56");
      expect(result.theme).toBe(theme);
      expect(compareCalculatorGeometry(domGeometry, result).maxDelta).toBeLessThanOrEqual(1);
      const initial = PNG.sync.read(readFileSync(join(directory, "initial.png")));
      const final = PNG.sync.read(readFileSync(join(directory, "result.png")));
      expect(final.width).toBe(320 * Number(scale));
      expect(final.height).toBe(480 * Number(scale));
      expect([...final.data.subarray(0, 4)]).toEqual(background);
      expect(final.data.equals(initial.data)).toBe(false);
      results.push(
        result.nodes.map((node) => ({
          kind: node.kind,
          rect: node.rect,
        })),
      );
    }
    expect(results[0]).toEqual(results[1]);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("calculator operation scenarios paint results and clear the pending operator", async () => {
  const out = mkdtempSync(join(tmpdir(), "yore-calc-operations-"));
  try {
    await renderCalculatorScenario({ out, scenario: "operations" });
    const result = readResult(join(out, "result.json"));
    const records = result.trace.filter((sample) => sample.type === "operation-result");
    expect(records.map((sample) => sample.display)).toEqual([
      "1.25",
      "-5",
      "0.25",
      "8",
      "20",
      "Error",
      "0",
    ]);
    const initial = PNG.sync.read(readFileSync(join(out, "initial.png")));
    for (const sample of records) {
      const painted = PNG.sync.read(readFileSync(join(out, `${String(sample.name)}.png`)));
      // Compare only the display interior: cursor/focus elsewhere is irrelevant.
      let changed = 0;
      for (let y = 49; y < 90; y++)
        for (let x = 29; x < 205; x++) {
          const i = (y * initial.width + x) * 4;
          if (
            !sameCompositedPixel(initial.data.subarray(i, i + 4), painted.data.subarray(i, i + 4))
          )
            changed++;
        }
      if (sample.name === "clear") expect(changed).toBe(0);
      else expect(changed).toBeGreaterThan(0);
    }
    const pending = PNG.sync.read(readFileSync(join(out, "pending.png")));
    const cleared = PNG.sync.read(readFileSync(join(out, "clear.png")));
    const plus = result.nodes.find((node) => node.kind === "button" && node.text === "+");
    // Rects are intentionally fractional; raster sample coordinates are integral.
    const x = Math.floor(plus.rect.left) + 16 + 5;
    const y = Math.floor(plus.rect.top) + 16 + 5;
    const index = (y * pending.width + x) * 4;
    expectCompositedPixel(pending.data.subarray(index, index + 4), [185, 197, 219, 255]);
    expectCompositedPixel(cleared.data.subarray(index, index + 4), [228, 234, 242, 255]);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
