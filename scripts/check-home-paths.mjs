#!/usr/bin/env bun
// Hard-coded /Home path gate.
//
// Code asks the filesystem for a folder by meaning — `folder("documents")`,
// `appDataFolder("stickies")` (sdk/system/files.ts) — instead of writing a
// Yore VFS path, so a standalone app's real-filesystem backend can answer with
// real Mac paths. This gate fails on a quoted `/Home` (code or comment, so
// examples teach the API too) in apps/, sdk/ and shell/. Exempt: tests (VFS
// fixtures), generated Wren bindings, and sdk/system/files/internal/ — the
// Yore VFS itself, which defines /Home.
//
// A delete-only ledger (check-home-paths.ledger.json) lists the files not yet
// converted. A file with hits that is not listed fails; a listed file without
// hits fails too, so the ledger only shrinks. `--write-ledger` seeds it once
// and refuses to run while a ledger exists. Wired into `bun run typecheck`.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const LEDGER = join(ROOT, "scripts/check-home-paths.ledger.json");
const EXTENSIONS = [".ts", ".tsx", ".wap", ".wren", ".wrench"];
const EXEMPT = [/\.test\.tsx?$/, /^sdk\/wren\/generated\//, /^sdk\/system\/files\/internal\//];
const HOME = /["'`]\/Home(?![\w-])/;

/**
 * The lines of one source that quote a /Home path.
 * @param {string} source
 * @returns {{ line: number; text: string }[]}
 */
export function findHomePaths(source) {
  /** @type {{ line: number; text: string }[]} */
  const hits = [];
  source.split("\n").forEach((text, index) => {
    if (HOME.test(text)) hits.push({ line: index + 1, text: text.trim() });
  });
  return hits;
}

/** @param {string} dir @returns {string[]} */
function walk(dir) {
  /** @type {string[]} */
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else if (EXTENSIONS.some((ext) => name.endsWith(ext))) out.push(path);
  }
  return out;
}

/** @returns {Map<string, { line: number; text: string }[]>} */
function scan() {
  /** @type {Map<string, { line: number; text: string }[]>} */
  const found = new Map();
  for (const top of ["apps", "sdk", "shell"]) {
    const dir = join(ROOT, top);
    if (!existsSync(dir)) continue;
    for (const path of walk(dir)) {
      const rel = relative(ROOT, path);
      if (EXEMPT.some((pattern) => pattern.test(rel))) continue;
      const hits = findHomePaths(readFileSync(path, "utf8"));
      if (hits.length) found.set(rel, hits);
    }
  }
  return found;
}

if (import.meta.main) {
  const found = scan();
  if (process.argv.includes("--write-ledger")) {
    if (existsSync(LEDGER)) {
      console.error("check-home-paths: the ledger exists; it only shrinks");
      process.exit(1);
    }
    writeFileSync(LEDGER, `${JSON.stringify([...found.keys()].sort(), null, 2)}\n`);
    console.log(`check-home-paths: ledger seeded with ${String(found.size)} files`);
    process.exit(0);
  }
  /** @type {unknown} */
  const parsed = existsSync(LEDGER) ? JSON.parse(readFileSync(LEDGER, "utf8")) : [];
  if (!Array.isArray(parsed) || !parsed.every((entry) => typeof entry === "string"))
    throw new Error("check-home-paths: the ledger must be a list of paths");
  /** @type {string[]} */
  const ledger = parsed;
  const listed = new Set(ledger);
  const errors = [];
  for (const [file, hits] of found) {
    if (listed.has(file)) continue;
    for (const hit of hits)
      errors.push(
        `${file}:${String(hit.line)}: hard-coded /Home path — ask folder()/appDataFolder() (sdk/system/files.ts): ${hit.text}`,
      );
  }
  for (const file of ledger)
    if (!found.has(file))
      errors.push(
        `${file}: no /Home paths left — delete it from scripts/check-home-paths.ledger.json`,
      );
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exit(1);
  }
  console.log(
    `✓ home-paths gate: no hard-coded /Home paths, apart from ${String(ledger.length)} ledgered files (delete-only).`,
  );
}
