/** Opt-in ABI, visual-frame, and APU synthesis exercise for every cartridge in
 * the shipped WASM-4 catalog.
 * Usage: bun scripts/wasm4-catalog-matrix.ts /path/to/carts [--download]
 * A populated cache may be checked offline by omitting --download. This is
 * kept outside CI because those cartridges are hosted by a third party.
 */
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { Wasm4Apu } from "../sdk/platform/vendors/wasm4-apu.ts";
import { Wasm4Runtime } from "../sdk/platform/vendors/wasm4-runtime.ts";

interface CatalogEntry {
  readonly slug: string;
  readonly label: string;
}

function frameChecksum(pixels: Uint8ClampedArray): number {
  let hash = 2166136261;
  for (let i = 0; i < pixels.length; i += 4) {
    hash = Math.imul(hash ^ (pixels[i] ?? 0), 16777619) >>> 0;
    hash = Math.imul(hash ^ (pixels[i + 1] ?? 0), 16777619) >>> 0;
    hash = Math.imul(hash ^ (pixels[i + 2] ?? 0), 16777619) >>> 0;
  }
  return hash;
}

function hasMultipleColors(pixels: Uint8ClampedArray): boolean {
  const r0 = pixels[0];
  const g0 = pixels[1];
  const b0 = pixels[2];
  for (let i = 4; i < pixels.length; i += 4) {
    if (pixels[i] !== r0 || pixels[i + 1] !== g0 || pixels[i + 2] !== b0) return true;
  }
  return false;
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
let visualVisible = 0;
let audioActive = 0;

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
  const apu = new Wasm4Apu();
  let toneCalls = 0;
  let audibleSamples = 0;
  let visibleFrames = 0;
  const runtime = new Wasm4Runtime(game.slug, {
    readDisk: () => null,
    writeDisk: () => {},
    tone: (frequency, duration, volume, flags) => {
      toneCalls++;
      apu.tone(frequency, duration, volume, flags);
    },
    trace: () => {},
  });
  try {
    await runtime.load(bytes);
    let lastHash = 0;
    for (let tick = 0; tick < 30; tick++) {
      runtime.input([tick % 10 === 0 ? 1 : 0, 0, 0, 0], 80, 80, tick % 10 === 0 ? 1 : 0);
      const frame = runtime.update();
      if (frame.length !== 160 * 160 * 4) throw new Error("unexpected framebuffer size");
      if (hasMultipleColors(frame)) visibleFrames++;
      lastHash = frameChecksum(frame);
      apu.tick();
      const [left, right] = apu.render();
      for (let s = 0; s < left.length; s++) {
        const l = left[s] ?? 0;
        const r = right[s] ?? 0;
        if (!Number.isFinite(l) || !Number.isFinite(r)) throw new Error("non-finite APU sample");
        if (Math.abs(l) > 1e-6 || Math.abs(r) > 1e-6) audibleSamples++;
      }
    }
    const state = runtime.saveState();
    const afterSave = runtime.update();
    runtime.restoreState(state);
    const afterRestore = runtime.update();
    if (frameChecksum(afterRestore) !== frameChecksum(afterSave))
      throw new Error("save/restore framebuffer mismatch");
    await runtime.restart();
    runtime.update();
    if (visibleFrames > 0) visualVisible++;
    if (audibleSamples > 0) audioActive++;
    console.log(
      `PASS ${game.slug} (visible=${String(visibleFrames)}/30 tones=${String(toneCalls)} audio=${String(audibleSamples)} hash=0x${lastHash.toString(16)})`,
    );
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
  `${String(catalog.length - failures.length - upstreamFaults.length)} pass (${String(visualVisible)} visible, ${String(audioActive)} audible), ${String(upstreamFaults.length)} known upstream fault, ${String(failures.length)} fail / ${String(catalog.length)} catalog cartridges`,
);
for (const failure of failures) console.error(`FAIL ${failure}`);
if (failures.length) process.exitCode = 1;
