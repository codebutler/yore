// The size gate: a packaged app carries its own code, the window system and
// the services it imports, not the desktop. Each app's generated standalone
// main.ts is bundled in memory and its inputs read.
import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mainEntrySource, writeAppPackage } from "./build-app.ts";
import { chainTo, type Input } from "./bundle-graph.ts";

/** What a standalone native app must never carry. */
const DESKTOP_ONLY =
  /^(sdk\/wren\/|shell\/file-manager\/|sdk\/system\/speech\/|vendor\/(sam|dectalk|mespeak|flite|pico|macintalk)\/|shell\/app-providers\.ts$|shell\/wrap-app-provider\.ts$)/;

/** What a standalone Wrench form app must never carry: the desktop's app
 *  providers and file manager, YoreOS's composition, Wrench and its
 *  language service. */
const WRENCH_DESKTOP_ONLY =
  /^(shell\/app-providers\.ts$|shell\/wrap-app-provider\.ts$|shell\/file-manager\/|shell\/platforms\/yoreos\.ts$|apps\/wrench\/|sdk\/wren\/language\/)/;

/** An app's standalone graph: its bundled inputs and the generated entry.
 *  `bun` picks the entry its build ships (Bun's or ScriptC's main.ts). */
async function appGraph(id: string, { bun }: { bun: boolean }) {
  const directory = mkdtempSync(join(tmpdir(), "standalone-graph-"));
  try {
    const written = await writeAppPackage(id, join(directory, "package.ts"));
    const entry = join(directory, "main.ts");
    writeFileSync(entry, await mainEntrySource(written, { bun }));
    const result = await Bun.build({
      entrypoints: [entry],
      target: "bun",
      write: false,
      metafile: true,
    });
    if (!result.success) throw new Error(result.logs.map(String).join("\n"));
    const inputs = (result.metafile?.inputs ?? {}) as Record<string, Input>;
    const files = Object.keys(inputs);
    const bytes = files.reduce((sum, file) => sum + (inputs[file]?.bytes ?? 0), 0);
    console.log(
      `[standalone-graph] ${id}: ${String(files.length)} files, ${(bytes / 1e6).toFixed(2)} MB`,
    );
    // The generated entry itself, matched by its real path: the graph may
    // hold other main.ts files (sdk/wren/main.ts).
    const real = realpathSync(entry);
    const main = files.find((file) => resolve(file) === real) ?? "";
    return { inputs, files, main };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Each offender whose importer is not itself an offender, with the chain
 *  that reaches it: where the desktop leaks in. */
function leaksOf(
  inputs: Record<string, Input>,
  files: readonly string[],
  main: string,
  only: RegExp,
) {
  return files
    .filter((file) => only.test(file))
    .map((file) => ({ file, chain: chainTo(inputs, main, file) }))
    .filter(({ chain }) => {
      const importer = chain.split("\n").at(-2)?.trim().split(" ")[0] ?? "";
      return !only.test(importer);
    })
    .map(({ file, chain }) => `${file}\n    ${chain}`);
}

test("standalone Glyphs ships without the desktop", async () => {
  const { inputs, files, main } = await appGraph("glyphs", { bun: false });
  // The bundle really holds the app (an empty graph would pass vacuously).
  expect(main).not.toBe("");
  expect(files).toContain("apps/glyphs/view.ts");
  expect(files).toContain("shell/platforms/macos-app/runtime.ts");
  expect(leaksOf(inputs, files, main, DESKTOP_ONLY)).toEqual([]);
}, 60_000);

// The bound is 800 inputs: the measured 732 files (8.08 MB, 2026-11-26, from
// 1,730 / 16.09 MB before the desktop was cut out) plus headroom. The plan's
// estimate of 600 predates measuring the floor: even with sdk/gui/toolkit.ts
// gone entirely the graph is 611, because Glyphs genuinely uses the Skia
// renderer, the toolkit's widgets and the window system. The bound catches a
// regrowth of the desktop, not that floor.
test("standalone Glyphs carries fewer than 800 files", async () => {
  const { files } = await appGraph("glyphs", { bun: false });
  expect(files.length).toBeLessThan(800);
}, 60_000);

test("standalone Calc ships without the desktop", async () => {
  // Calc ships as a Bun build, so its gate reads Bun's entry.
  const { inputs, files, main } = await appGraph("calc", { bun: true });
  // The bundle really holds the app and its run time (an empty graph would
  // pass vacuously).
  expect(main).not.toBe("");
  expect(files).toContain("shell/platforms/macos-app/runtime.ts");
  expect(files).toContain("sdk/wren/runtime/runtime.ts");
  expect(files).toContain("sdk/wren/generated/gui/form/host.ts");
  expect(leaksOf(inputs, files, main, WRENCH_DESKTOP_ONLY)).toEqual([]);
}, 60_000);

// The bound is 1,800 inputs: the measured 1,673 files (12.26 MB, 2026-12-04,
// Bun's entry) plus the same ~8% headroom as Glyphs'. Calc carries the Wren
// VM, the form runtime and its reduced bindings on top of what Glyphs
// carries (743 files / 8.20 MB on ScriptC's entry). Of the 1,673, 566 files
// (1.14 MB) are the generated descriptors of every Wren module, reached
// through sdk/wren/generated/index.ts from two importers: sdk/wren/stdlib.ts
// (it picks the carried modules out of every module) and
// sdk/wren/runtime/controls/widget-control.ts (it names a widget's class).
// Both would have to stop importing it for the graph to lose them; the bound
// holds today's graph, not that floor.
test("standalone Calc carries fewer than 1,800 files", async () => {
  const { files } = await appGraph("calc", { bun: true });
  expect(files.length).toBeLessThan(1800);
}, 60_000);
