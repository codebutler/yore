// Who may open a port to other computers on YoreNet, read from the sources.
// Everything that registers a listener is for this computer and its guests
// unless it passes `neighbors`. Opening another port means adding it here: say
// in the review what a stranger's computer can do with it.

import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const SKIPPED = new Set(["node_modules", "generated", "vendors"]);
/** Defines the option and passes it on. */
const REGISTRY = "sdk/system/vnet/internal/services.ts";

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIPPED.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.[jt]sx?$/.test(name) && !/\.test\.[jt]sx?$/.test(name)) out.push(path);
  }
  return out;
}

/** `neighbors` as an option: `neighbors: x`, `"neighbors": x` or `{ neighbors }`. */
const OPTION =
  /(?<!["']|\b(?:let|const|var) )\bneighbors\s*(?::(?!\s*(?:boolean|false)\b)|[,}])|["']neighbors["']\s*:(?!\s*false\b)/;

/** The lines that give a listener's `neighbors` a value other than false. */
function openings(code: string): string[] {
  if (!/\bregister(?:Udp)?Service\b|\blisten\s*:\s*\[/.test(code)) return [];
  return code
    .replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "")
    .split("\n")
    .filter((line) => OPTION.test(line))
    .map((line) => line.trim());
}

test("only the web gateway's ports are opened to neighbors", () => {
  const found = ["apps", "sdk", "shell"]
    .flatMap((dir) => sources(join(ROOT, dir)))
    .map((path) => ({ file: relative(ROOT, path), lines: openings(readFileSync(path, "utf8")) }))
    .filter(({ file, lines }) => lines.length > 0 && file !== REGISTRY)
    .flatMap(({ file, lines }) => lines.map((line) => `${file}: ${line}`));
  expect(found.sort()).toEqual([
    // The published site.
    'apps/settings-yorenet/manifest.ts: { port: 443, protocol: "https", neighbors: true },',
    'apps/settings-yorenet/manifest.ts: { port: 80, protocol: "http", neighbors: true },',
    // Hands on what a manifest says.
    "sdk/system/vnet/internal/proxy/index.ts: neighbors: binding.neighbors,",
  ]);
});

test("the scan sees each way to open one", () => {
  for (const call of [
    "registerService({ port: 1, neighbors: true, onConnection })",
    "registerUdpService({ port: 1, neighbors, onDatagram })",
    'registerService({ port: 1, "neighbors": open() })',
    "const proxy = { listen: [{ port: 1, neighbors: !0 }] }",
  ])
    expect(openings(call)).toEqual([call]);
  for (const call of [
    "registerService({ port: 1, onConnection })",
    "registerService({ port: 1, neighbors: false, onConnection })",
    "// registerService({ neighbors: true })",
  ])
    expect(openings(call)).toEqual([]);
});
