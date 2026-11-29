/** Opt-in ABI exercise for every cartridge in the shipped WASM-4 catalog.
 * Usage: bun scripts/wasm4-catalog-matrix.ts /path/to/carts --download
 * A populated cache may be checked offline by omitting --download. This is
 * kept outside CI because those cartridges are hosted by a third party.
 */
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { Wasm4Runtime } from "../sdk/platform/vendors/wasm4-runtime.ts";

interface CatalogEntry {
  readonly slug: string;
  readonly label: string;
}

const cache = process.argv[2];
if (!cache) throw new Error("Pass a directory containing <catalog-slug>.wasm files");
const download = process.argv.includes("--download");
if (download) await mkdir(cache, { recursive: true });
const catalog = (await Bun.file(
  new URL("../vendor/wasm4/catalog.json", import.meta.url),
).json()) as CatalogEntry[];
const failures: string[] = [];
const upstreamFaults: string[] = [];

for (const game of catalog) {
  const file = Bun.file(resolve(cache, `${game.slug}.wasm`));
  if (download && !(await file.exists())) {
    try {
      const response = await fetch(`https://wasm4.org/carts/${encodeURIComponent(game.slug)}.wasm`);
      if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
      await Bun.write(file, await response.arrayBuffer());
    } catch (error) {
      failures.push(`${game.slug}: download failed: ${String(error)}`);
      continue;
    }
  }
  if (!(await file.exists())) {
    failures.push(`${game.slug}: cartridge missing from ${cache}`);
    continue;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!bytes.length) {
    failures.push(`${game.slug}: cartridge is empty`);
    continue;
  }
  const runtime = new Wasm4Runtime(game.slug, {
    readDisk: () => null,
    writeDisk: () => {},
    tone: () => {},
    trace: () => {},
  });
  try {
    await runtime.load(bytes);
    for (let tick = 0; tick < 30; tick++) {
      runtime.input([tick % 10 === 0 ? 1 : 0, 0, 0, 0], 80, 80, tick % 10 === 0 ? 1 : 0);
      if (runtime.update().length !== 160 * 160 * 4) throw new Error("unexpected framebuffer size");
    }
    const state = runtime.saveState();
    runtime.restoreState(state);
    await runtime.restart();
    runtime.update();
    console.log(`PASS ${game.slug}`);
  } catch (error) {
    // The original vendored WASM-4 player traps on this cartridge under the
    // same synthetic input. Keep the exception visible until upstream changes.
    if (
      game.slug === "text-input" &&
      String(error).toLowerCase().includes("out of bounds memory access")
    ) {
      upstreamFaults.push(game.slug);
      console.log(`UPSTREAM FAULT ${game.slug}: ${String(error)}`);
    } else failures.push(`${game.slug}: ${String(error)}`);
  }
}

console.log(
  `${String(catalog.length - failures.length - upstreamFaults.length)} pass, ${String(upstreamFaults.length)} known upstream fault, ${String(failures.length)} fail / ${String(catalog.length)} catalog cartridges`,
);
for (const failure of failures) console.error(`FAIL ${failure}`);
if (failures.length) process.exitCode = 1;
