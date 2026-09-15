#!/usr/bin/env bun
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const svg = readFileSync(new URL("../../img/filters.svg", import.meta.url), "utf8");
// Validate the entire XML document, not just the matrix-shaped substrings.
execFileSync(
  "python3",
  ["-c", "import sys, xml.etree.ElementTree as ET; ET.fromstring(sys.stdin.read())"],
  { input: svg, encoding: "utf8" },
);
const matrices = {};
for (const mode of ["light", "dark"]) {
  const filter = svg.match(
    new RegExp(
      `<filter id="blueprint-${mode}" color-interpolation-filters="sRGB">([\\s\\S]*?)</filter>`,
    ),
  );
  const values = filter?.[1].match(/<feColorMatrix type="matrix" values="([^"]+)"\s*\/>/);
  if (!values) throw new Error(`Missing blueprint-${mode} matrix`);
  const numbers = values[1].trim().split(/\s+/).map(Number);
  if (numbers.length !== 20 || !numbers.every(Number.isFinite))
    throw new Error(`Invalid blueprint-${mode} matrix`);
  matrices[mode] = numbers;
}
const output = fileURLToPath(
  new URL("../../sdk/platform/renderer/blueprint-filters.ts", import.meta.url),
);
const source = `// Generated from img/filters.svg by scripts/renderer/build-blueprint-filters.mjs.\nexport const BLUEPRINT_FILTERS = ${JSON.stringify(matrices)} as const;\n`;
const formatted = execFileSync("bunx", ["oxfmt", `--stdin-filepath=${output}`], {
  input: source,
  encoding: "utf8",
});
if (process.argv.includes("--check")) {
  if (readFileSync(output, "utf8") !== formatted)
    throw new Error(
      "Blueprint filters are stale; run bun scripts/renderer/build-blueprint-filters.mjs",
    );
} else writeFileSync(output, formatted);
console.log("Blueprint filter matrices match the browser SVG source.");
