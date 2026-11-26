// The size gate: a packaged native app carries its own code, the window
// system and the services it imports, not the desktop. The generated
// standalone main.ts for Glyphs is bundled in memory and its inputs read.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mainEntrySource, writeAppPackage } from "./build-app.ts";

/** What a standalone native app must never carry. */
const DESKTOP_ONLY =
  /^(sdk\/wren\/|shell\/file-manager\/|sdk\/system\/speech\/|vendor\/(sam|dectalk|mespeak|flite|pico|macintalk)\/|shell\/app-providers\.ts$|shell\/wrap-app-provider\.ts$)/;

interface Input {
  readonly bytes: number;
  readonly imports: readonly { readonly path: string; readonly kind: string }[];
}

/** The import chain from `entry` to `target`, shortest first. */
function chainTo(inputs: Record<string, Input>, entry: string, target: string): string {
  const previous = new Map<string, { from: string; kind: string }>();
  const queue = [entry];
  const seen = new Set(queue);
  while (queue.length) {
    const file = queue.shift() ?? "";
    for (const edge of inputs[file]?.imports ?? []) {
      if (!inputs[edge.path] || seen.has(edge.path)) continue;
      seen.add(edge.path);
      previous.set(edge.path, { from: file, kind: edge.kind });
      queue.push(edge.path);
    }
  }
  const chain = [target];
  for (let step = previous.get(target); step; step = previous.get(step.from))
    chain.unshift(`${step.from} ${step.kind === "dynamic-import" ? "~import()~>" : "->"}`);
  return chain.join("\n    ");
}

/** Glyphs' standalone graph: its bundled inputs and the entry. */
async function glyphsGraph() {
  const directory = mkdtempSync(join(tmpdir(), "standalone-graph-"));
  try {
    await writeAppPackage("glyphs", join(directory, "package.ts"));
    const entry = join(directory, "main.ts");
    writeFileSync(entry, await mainEntrySource("glyphs", { bun: false, wren: false }));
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
      `[standalone-graph] glyphs: ${String(files.length)} files, ${(bytes / 1e6).toFixed(2)} MB`,
    );
    return { inputs, files, main: files.find((file) => file.endsWith("/main.ts")) ?? "" };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("standalone Glyphs ships without the desktop", async () => {
  const { inputs, files, main } = await glyphsGraph();
  // The bundle really holds the app (an empty graph would pass vacuously).
  expect(files).toContain("apps/glyphs/view.ts");
  expect(files).toContain("shell/platforms/macos-app/runtime.ts");
  // Each offender whose importer is not itself an offender: where the
  // desktop leaks in, with the chain that reaches it.
  const leaks = files
    .filter((file) => DESKTOP_ONLY.test(file))
    .map((file) => ({ file, chain: chainTo(inputs, main, file) }))
    .filter(({ chain }) => {
      const importer = chain.split("\n").at(-2)?.trim().split(" ")[0] ?? "";
      return !DESKTOP_ONLY.test(importer);
    })
    .map(({ file, chain }) => `${file}\n    ${chain}`);
  expect(leaks).toEqual([]);
}, 60_000);

// The bound is 800 inputs: the measured 732 files (8.08 MB, 2026-11-26, from
// 1,730 / 16.09 MB before the desktop was cut out) plus headroom. The plan's
// estimate of 600 predates measuring the floor: even with sdk/gui/toolkit.ts
// gone entirely the graph is 611, because Glyphs genuinely uses the Skia
// renderer, the toolkit's widgets and the window system. The bound catches a
// regrowth of the desktop, not that floor.
test("standalone Glyphs carries fewer than 800 files", async () => {
  const { files } = await glyphsGraph();
  expect(files.length).toBeLessThan(800);
}, 60_000);
