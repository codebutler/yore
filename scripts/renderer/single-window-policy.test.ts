import { compareCalculatorGeometry } from "./compare-calculator-geometry.mjs";
import domGeometry from "./fixtures/calculator-dom.json";
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { PNG } from "pngjs";

// Each test spawns render-calc.mjs, which boots the whole calculator through the
// CPU renderer — 2.2 s, 3.3 s and 4.2 s respectively on an idle M-series laptop.
// Against bun's 5 s default that is barely one run of headroom, and the
// operations scenario was measured timing out at 5.0 s with every core
// saturated. The cost is the harness the assertions need, so raise the limit
// rather than trim the scenarios.
const RENDER_TIMEOUT_MS = 30_000;

test(
  "isolated host handles real frame-control clicks and renders visibility transitions",
  () => {
    const out = mkdtempSync(join(tmpdir(), "yore-frame-policy-"));
    try {
      const run = spawnSync(
        process.execPath,
        [
          fileURLToPath(new URL("../render-calc.mjs", import.meta.url)),
          "--out",
          out,
          "--scenario",
          "frame",
        ],
        { encoding: "utf8" },
      );
      expect(run.stderr).toBe("");
      expect(run.status).toBe(0);
      const result = JSON.parse(readFileSync(join(out, "result.json"), "utf8"));
      expect(result.browserGlobals).toBe(false);
      expect(result.hostState).toEqual({ closed: false, minimized: false });
      expect(
        result.trace
          .filter((sample: { type: string }) => sample.type === "frame-intent")
          .map((sample: { intent: { type: string } }) => sample.intent.type),
      ).toEqual(["collapse", "collapse", "minimize", "close"]);
      const initial = PNG.sync.read(readFileSync(join(out, "initial.png")));
      const inactive = PNG.sync.read(readFileSync(join(out, "inactive.png")));
      expect(inactive.data.equals(initial.data)).toBe(false);
      // The accepted inactive frame applies 0.92 opacity to its complete surface.
      // Sample a key-face interior so neither text nor borders affect the blend.
      const seven = result.nodes.find(
        (node: { kind: string; text: string }) => node.kind === "button" && node.text === "7",
      );
      const keyX = Math.floor(seven.rect.left) + 16 + 5;
      const keyY = Math.floor(seven.rect.top) + 16 + 5;
      const keyIndex = (keyY * initial.width + keyX) * 4;
      const activeKey = [...initial.data.subarray(keyIndex, keyIndex + 4)];
      const hostBackground = [...initial.data.subarray(0, 4)];
      expect([...inactive.data.subarray(keyIndex, keyIndex + 4)]).toEqual([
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
        const hover = PNG.sync.read(readFileSync(join(out, `${name}.png`)));
        const node = result.nodes.find((node: { kind: string }) => node.kind === kind);
        let changed = 0;
        for (let y = 0; y < initial.height; y++)
          for (let x = 0; x < initial.width; x++) {
            const i = (y * initial.width + x) * 4;
            if (hover.data.subarray(i, i + 4).equals(initial.data.subarray(i, i + 4))) continue;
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
        expect(restored.data.equals(hovered.data)).toBe(true);
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  },
  RENDER_TIMEOUT_MS,
);

test(
  "light and dark CPU hosts share logical geometry at different backing scales",
  () => {
    const out = mkdtempSync(join(tmpdir(), "yore-theme-render-"));
    try {
      const results = [];
      for (const [theme, scale, background] of [
        ["light", "1", [242, 246, 250, 255]],
        ["dark", "2", [21, 30, 44, 255]],
      ] as const) {
        const directory = join(out, theme);
        const run = spawnSync(
          process.execPath,
          [
            fileURLToPath(new URL("../render-calc.mjs", import.meta.url)),
            "--out",
            directory,
            "--theme",
            theme,
            "--scale",
            scale,
            "--scenario",
            "keyboard",
          ],
          { encoding: "utf8" },
        );
        expect(run.stderr).toBe("");
        expect(run.status).toBe(0);
        const result = JSON.parse(readFileSync(join(directory, "result.json"), "utf8"));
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
          result.nodes.map((node: { kind: string; rect: unknown }) => ({
            kind: node.kind,
            rect: node.rect,
          })),
        );
      }
      expect(results[0]).toEqual(results[1]);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  },
  RENDER_TIMEOUT_MS,
);

test(
  "calculator operation scenarios paint results and clear the pending operator",
  () => {
    const out = mkdtempSync(join(tmpdir(), "yore-calc-operations-"));
    try {
      const run = spawnSync(
        process.execPath,
        [
          fileURLToPath(new URL("../render-calc.mjs", import.meta.url)),
          "--out",
          out,
          "--scenario",
          "operations",
        ],
        { encoding: "utf8" },
      );
      expect(run.stderr).toBe("");
      expect(run.status).toBe(0);
      const result = JSON.parse(readFileSync(join(out, "result.json"), "utf8"));
      const records = result.trace.filter(
        (sample: { type: string }) => sample.type === "operation-result",
      );
      expect(records.map((sample: { display: string }) => sample.display)).toEqual([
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
        const painted = PNG.sync.read(readFileSync(join(out, `${sample.name}.png`)));
        // Compare only the display interior: cursor/focus elsewhere is irrelevant.
        let changed = 0;
        for (let y = 49; y < 90; y++)
          for (let x = 29; x < 205; x++) {
            const i = (y * initial.width + x) * 4;
            if (!initial.data.subarray(i, i + 4).equals(painted.data.subarray(i, i + 4))) changed++;
          }
        if (sample.name === "clear") expect(changed).toBe(0);
        else expect(changed).toBeGreaterThan(0);
      }
      const pending = PNG.sync.read(readFileSync(join(out, "pending.png")));
      const cleared = PNG.sync.read(readFileSync(join(out, "clear.png")));
      const plus = result.nodes.find(
        (node: { kind: string; text: string }) => node.kind === "button" && node.text === "+",
      );
      // Rects are intentionally fractional; raster sample coordinates are integral.
      const x = Math.floor(plus.rect.left) + 16 + 5;
      const y = Math.floor(plus.rect.top) + 16 + 5;
      const index = (y * pending.width + x) * 4;
      expect([...pending.data.subarray(index, index + 4)]).toEqual([185, 197, 219, 255]);
      expect([...cleared.data.subarray(index, index + 4)]).toEqual([228, 234, 242, 255]);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  },
  RENDER_TIMEOUT_MS,
);
