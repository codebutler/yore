#!/usr/bin/env bun
// Revert false-positive `yore.` → `yore.` replacements where `cb` was a JS
// identifier (callback / bbox / controls bag), not a prefs/bus string key.
import { readFileSync, writeFileSync } from "fs";
import { spawnSync } from "child_process";

const diff = spawnSync("git", ["diff", "origin/main", "-U0", "--", "js", "sdk"], {
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
}).stdout;

let path = null;
let oldLine = 0;
let newLine = 0;
const hunkRe = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
/** @type {Map<string, {kind:string,line:number,text:string}[]>} */
const files = new Map();

for (const line of diff.split("\n")) {
  if (line.startsWith("diff --git ")) {
    path = null;
    continue;
  }
  if (line.startsWith("+++ b/")) {
    path = line.slice(6);
    continue;
  }
  const hm = hunkRe.exec(line);
  if (hm) {
    oldLine = parseInt(hm[1], 10);
    newLine = parseInt(hm[2], 10);
    continue;
  }
  if (!path) continue;
  if (line.startsWith("-") && !line.startsWith("---")) {
    if (!files.has(path)) files.set(path, []);
    files.get(path).push({ kind: "-", line: oldLine, text: line.slice(1) });
    oldLine++;
  } else if (line.startsWith("+") && !line.startsWith("+++")) {
    if (!files.has(path)) files.set(path, []);
    files.get(path).push({ kind: "+", line: newLine, text: line.slice(1) });
    newLine++;
  } else if (line.startsWith(" ")) {
    oldLine++;
    newLine++;
  }
}

/** @param {string} s */
function isQuotedCbDot(s) {
  return /["'`][^"'`]*\bcb\./.test(s) || /\bcb\.[a-zA-Z0-9_.-]*["'`]/.test(s);
}

/** @type {Map<string, {from:string,to:string}[]>} */
const fixesByFile = new Map();
let fixCount = 0;

for (const [file, entries] of files) {
  const dels = entries.filter((e) => e.kind === "-");
  const adds = entries.filter((e) => e.kind === "+");
  let ai = 0;
  for (const d of dels) {
    if (!d.text.includes("cb.") || isQuotedCbDot(d.text)) continue;
    while (ai < adds.length && adds[ai].line < d.line - 5) ai++;
    for (let j = ai; j < adds.length && adds[j].line <= d.line + 30; j++) {
      const a = adds[j];
      if (!a.text.includes("yore.")) continue;
      const varProps = [...d.text.matchAll(/(?<!["'`.\w])cb\.([a-zA-Z_][\w]*)/g)].map((m) => m[1]);
      if (!varProps.length) continue;
      let to = a.text;
      for (const prop of new Set(varProps)) {
        to = to.replaceAll(`yore.${String(prop)}`, `yore.${String(prop)}`);
      }
      if (to !== a.text) {
        if (!fixesByFile.has(file)) fixesByFile.set(file, []);
        fixesByFile.get(file).push({ from: a.text, to });
        fixCount++;
        ai = j + 1;
        break;
      }
    }
  }
}

console.log(`planned line fixes: ${String(fixCount)} across ${String(fixesByFile.size)} files`);

let applied = 0;
let missed = 0;
for (const [file, fixes] of fixesByFile) {
  let text = readFileSync(file, "utf8");
  for (const f of fixes) {
    if (text.includes(f.from)) {
      text = text.replace(f.from, f.to);
      applied++;
    } else {
      missed++;
      console.warn("miss:", file, "→", f.from.trim().slice(0, 100));
    }
  }
  writeFileSync(file, text);
}
console.log(`applied: ${String(applied)}, missed: ${String(missed)}`);
