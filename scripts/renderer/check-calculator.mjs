#!/usr/bin/env bun
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== "--out"))
  throw new Error("Usage: bun scripts/renderer/check-calculator.mjs [--out directory]");
const out = args.length
  ? resolve(args[1])
  : await mkdtemp(join(tmpdir(), "yore-calculator-suite-"));
await mkdir(out, { recursive: true });
const results = [];
for (const theme of ["light", "dark"])
  for (const scale of [1, 2])
    for (const scenario of ["arithmetic", "keyboard", "operations", "frame"]) {
      const name = `${theme}-${scale}-${scenario}`;
      const run = spawnSync(
        process.execPath,
        [
          fileURLToPath(new URL("../render-calc.mjs", import.meta.url)),
          "--out",
          join(out, name),
          "--theme",
          theme,
          "--scale",
          String(scale),
          "--scenario",
          scenario,
        ],
        { encoding: "utf8" },
      );
      if (run.error) throw run.error;
      if (run.status !== 0) throw new Error(`${name} failed: ${run.stderr}\n${run.stdout}`);
      results.push({ name, ...JSON.parse(run.stdout) });
    }
await writeFile(join(out, "results.json"), JSON.stringify(results, null, 2) + "\n");
await writeFile(
  join(out, "index.html"),
  `<!doctype html><html lang="en"><meta charset="utf-8"><title>Browser-free calculator checks</title><h1>Browser-free calculator checks</h1><ul>${results.map(({ name }) => `<li><a href="${name}/index.html">${name}</a></li>`).join("\n")}</ul><a href="results.json">Machine-readable results</a></html>\n`,
);
console.log(JSON.stringify({ out, scenarios: results.length }));
