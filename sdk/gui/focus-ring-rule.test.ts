// The focus ring rule (`sdk/platform/renderer/focus-ring.ts`): every focus
// stop shows focus with the ONE desktop ring, `Style.focusRing()`. A focus
// state (`focusStyle(…)`, `focusWithin(…)`, `paintState("focus" | "focusWithin", …)`)
// must not draw an `outline(…)` of its own, and a recipe's focus refinement
// (`focus:`, `focused:`, `focusWithin:` in widget-defaults) must not carry an
// `outline:` — they say `focusRing` instead.
//
// A cheap scan, not a parser: it reads each call's balanced argument text, so
// a Style built in a variable and handed over later is out of its reach.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const SCANNED = ["sdk", "apps", "shell"];
const SKIPPED = new Set(["node_modules", "generated", "vendors"]);

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIPPED.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.tsx?$/.test(name) && !name.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

/** The text between the `(` at `open` and its matching `)`. */
function argument(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

const CALL = /\.(?:focusStyle|focusWithin)\(|\.paintState\(\s*"focus(?:Within)?"/g;
const RECIPE = /\b(?:focus|focused|focusWithin): \{/g;

/** The `{ … }` block that opens at `open`. */
function block(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return text.slice(open, i + 1);
  }
  return text.slice(open);
}

function line(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

describe("focus ring rule", () => {
  test("no focus state draws its own outline", () => {
    const offenders: string[] = [];
    for (const area of SCANNED) {
      for (const file of sources(join(ROOT, area))) {
        const text = readFileSync(file, "utf8");
        const name = relative(ROOT, file);
        for (const match of text.matchAll(CALL)) {
          const open = text.indexOf("(", match.index);
          if (/\.outline\(/.test(argument(text, open)))
            offenders.push(`${name}:${String(line(text, match.index))}`);
        }
        if (name.startsWith("sdk/platform/renderer/")) {
          for (const match of text.matchAll(RECIPE)) {
            const body = block(text, text.indexOf("{", match.index));
            if (/\boutline:/.test(body))
              offenders.push(`${name}:${String(line(text, match.index))}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
