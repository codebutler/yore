#!/usr/bin/env bun
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { renderCalculatorScenario } from "../render-calc.mjs";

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
      const name = `${theme}-${String(scale)}-${scenario}`;
      // In-process, so the sixteen scenarios share one CanvasKit compile
      // instead of sixteen cold `bun` processes.
      const summary = await renderCalculatorScenario({
        out: join(out, name),
        theme,
        scale,
        scenario,
      });
      results.push({ name, ...summary });
    }
await writeFile(join(out, "results.json"), JSON.stringify(results, null, 2) + "\n");
await writeFile(
  join(out, "index.html"),
  `<!doctype html><html lang="en"><meta charset="utf-8"><title>Browser-free calculator checks</title><h1>Browser-free calculator checks</h1><ul>${results.map(({ name }) => `<li><a href="${name}/index.html">${name}</a></li>`).join("\n")}</ul><a href="results.json">Machine-readable results</a></html>\n`,
);
console.log(JSON.stringify({ out, scenarios: results.length }));
