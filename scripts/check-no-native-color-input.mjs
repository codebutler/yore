#!/usr/bin/env bun
// Native-color-input gate (Wrench roadmap I9).
//
// `<input type="color">` was the last browser-native control the desktop
// borrowed, listed for years under CLAUDE.md's "Known gaps". The toolkit's
// `ColorPicker` replaced all four users (Burst via `PropertyGrid`, Page,
// Slide, Buzz) and `"color"` is gone from BOTH input-type unions
// (`Input.type()` and `ControlState.inputType`), so the compiler already
// rejects the typed route.
//
// This gate covers the routes a type cannot see: raw markup, a renderer
// setting `element.type` from a string literal, or a `.setAttribute("type",
// "color")`. If you need a colour affordance, use `ColorPicker` (or
// `ColorPickerPanel` for a docked one) — see `.claude/rules/gui-apps.md`.
// Wired into `bun run typecheck` next to the other toolkit gates.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const DIRS = ["sdk", "shell", "apps", "css"]
  .map((name) => join(ROOT, name))
  .filter((dir) => existsSync(dir));
const EXTENSIONS = [".ts", ".tsx", ".js", ".mjs", ".html", ".css"];

/** Markup, a DOM property assignment, or an attribute write. */
const PATTERNS = [
  /type\s*=\s*["']color["']/,
  /\btype\s*:\s*["']color["']/,
  /\.type\s*=\s*["']color["']/,
  /\.type\s*\(\s*["']color["']\s*\)/,
  /setAttribute\(\s*["']type["']\s*,\s*["']color["']\s*\)/,
];

/** True when a source line would reintroduce a native colour input. */
/** @param {string} line */ export function matchesNativeColorInput(line) {
  if (/^\s*(\/\/|\*|\/\*)/.test(line)) return false;
  // A CSS attribute selector styles existing content; it creates no desktop
  // control. Gecko's UA theme styles third-party page inputs this way.
  line = line.replace(/\[\s*type\s*=\s*["']color["']\s*\]/g, "");
  return PATTERNS.some((pattern) => pattern.test(line));
}

/** @param {string} dir @returns {string[]} */
function sources(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "vendor") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (EXTENSIONS.some((extension) => name.endsWith(extension))) out.push(path);
  }
  return out;
}

function scan() {
  const offenders = [];
  for (const dir of DIRS) {
    for (const file of sources(dir)) {
      const lines = readFileSync(file, "utf8").split("\n");
      for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        // A comment explaining the retirement is not a reintroduction.
        if (matchesNativeColorInput(line)) {
          offenders.push(`${file.slice(ROOT.length)}:${String(index + 1)}: ${line.trim()}`);
        }
      }
    }
  }
  return offenders;
}

if (import.meta.main) {
  const offenders = scan();
  if (offenders.length) {
    console.error(
      '✗ native-color-input gate: `<input type="color">` is retired — use the toolkit\'s `ColorPicker` (swatch button) or `ColorPickerPanel` (docked body):',
    );
    for (const offender of offenders) console.error("  " + offender);
    process.exit(1);
  }
  console.log('✓ native-color-input gate: no `<input type="color">` in the tree.');
}
