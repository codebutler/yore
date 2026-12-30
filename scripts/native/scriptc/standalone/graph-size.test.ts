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
 *  language service, and the complete Wren library (every module's
 *  descriptors and host adapters: a package carries its own modules'). */
const WRENCH_DESKTOP_ONLY =
  /^(shell\/app-providers\.ts$|shell\/wrap-app-provider\.ts$|shell\/file-manager\/|shell\/platforms\/yoreos\.ts$|apps\/wrench\/|sdk\/wren\/language\/|sdk\/wren\/generated\/index\.ts$|sdk\/wren\/generated\/host\.ts$|sdk\/wren\/full-generated-bindings\.ts$)/;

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

// Every app is gated on the entry its build ships: Bun's main.ts.
test("standalone Glyphs ships without the desktop", async () => {
  const { inputs, files, main } = await appGraph("glyphs", { bun: true });
  // The bundle really holds the app (an empty graph would pass vacuously).
  expect(main).not.toBe("");
  expect(files).toContain("apps/glyphs/view.ts");
  expect(files).toContain("shell/platforms/macos-app/runtime.ts");
  expect(leaksOf(inputs, files, main, DESKTOP_ONLY)).toEqual([]);
}, 60_000);

// The bound is 800 inputs: the measured 744 files (8.56 MB, 2026-12-04, Bun's
// entry; 732 / 8.08 MB on ScriptC's on 2026-11-26, from 1,730 / 16.09 MB
// before the desktop was cut out) plus headroom. The plan's estimate of 600
// predates measuring the floor: even with sdk/gui/toolkit.ts gone entirely
// the graph is 611, because Glyphs genuinely uses the Skia renderer, the
// toolkit's widgets and the window system. The bound catches a regrowth of
// the desktop, not that floor. Measured again at 800 on 2026-12-14 (the
// desktop-leak test above still passing): ordinary growth since 2026-12-04,
// the last of it Form folding into Window (#2814) and the native turn watch
// (#2811). The bound moved to 850, keeping the same headroom. Measured again
// at 850 on 2026-12-23 (the leak test still passing; main had 832): native
// canvas workers, screens and drives, and moving and renaming real files. The
// bound moved to 900. Counted again the same day (about 895, the leak test
// still passing): a file's versions, file servers, video, pointer lock and
// the settings two desktops share. The bound moved to 950. Counted at 951 on
// 2026-12-25 by the check of the joined Linux branches (the leak test still
// passing): saves that ask whose version stays, and what a question lies
// over. The bound moved to 1,000.
test("standalone Glyphs carries fewer than 1,000 files", async () => {
  const { files } = await appGraph("glyphs", { bun: true });
  expect(files.length).toBeLessThan(1000);
}, 60_000);

// The Wrench form apps carry the Wren VM, the form runtime and the generated
// modules their programs reach (descriptors and host adapters), on top of
// what Glyphs carries. Each bound is the measured graph plus about 8%.
// Measured again on 2026-12-20 with Bun's entry, the desktop-leak tests
// still passing: every app had grown to within 5 files of its bound since
// 2026-12-04 (ordinary growth), and std/insets (the Padding and Margin
// rows' value) added 4 more. Counted again on 2026-12-23, the desktop-leak
// tests still passing: real files keep their versions (the ledger, its
// packer and its database), and what Glyphs grew by.
const FORM_APPS = [
  // About 1,305 files.
  { id: "calc", bound: 1410 },
  // About 1,450 files.
  { id: "tasks", bound: 1565 },
  // About 1,655 files.
  { id: "telnet", bound: 1785 },
  // About 1,545 files.
  { id: "porthole", bound: 1665 },
] as const;

for (const { id, bound } of FORM_APPS) {
  test(`standalone ${id} ships without the desktop`, async () => {
    const { inputs, files, main } = await appGraph(id, { bun: true });
    // The bundle really holds the app and its run time (an empty graph would
    // pass vacuously).
    expect(main).not.toBe("");
    expect(files).toContain("shell/platforms/macos-app/runtime.ts");
    expect(files).toContain("sdk/wren/runtime/runtime.ts");
    expect(files).toContain("sdk/wren/generated/gui/toolkit/host.ts");
    expect(leaksOf(inputs, files, main, WRENCH_DESKTOP_ONLY)).toEqual([]);
  }, 60_000);

  test(`standalone ${id} carries fewer than ${String(bound)} files`, async () => {
    const { files } = await appGraph(id, { bun: true });
    expect(files.length).toBeLessThan(bound);
  }, 60_000);
}
