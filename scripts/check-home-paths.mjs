#!/usr/bin/env bun
// Hard-coded /Home path gate.
//
// Code asks the filesystem for a folder by meaning — `folder("documents")`,
// `appDataFolder("stickies")` (sdk/system/files.ts) — instead of writing a
// Yore VFS path, so a standalone app's real-filesystem backend can answer with
// real Mac paths. This gate fails on a quoted `/Home` (code or comment, so
// examples teach the API too) in apps/, sdk/ and shell/. Exempt: tests (VFS
// fixtures), generated Wren bindings, and sdk/system/files/internal/ — the
// Yore VFS itself, which defines /Home. In .wap, .wren and .wrench sources
// (YAML and Wren), an unquoted `/Home` that starts a value or a word — a
// YAML `persist: /Home/…`, a list item, a comment's path — counts too:
// YAML values need no quotes. There is no ledger: zero hits.
// `--root <dir>` scans another tree (the gate's own test). Wired into
// `bun run typecheck`.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const rootAt = process.argv.indexOf("--root");
const ROOT =
  rootAt >= 0 ? (process.argv[rootAt + 1] ?? "") : new URL("..", import.meta.url).pathname;
const EXTENSIONS = [".ts", ".tsx", ".wap", ".wren", ".wrench"];
const EXEMPT = [/\.test\.tsx?$/, /^sdk\/wren\/generated\//, /^sdk\/system\/files\/internal\//];
const HOME = /["'`]\/Home(?![\w-])/;
/** An unquoted /Home that starts a token: line start, or after a space, a
 *  YAML `:`, a bracket, a comma or `=`. */
const UNQUOTED_HOME = /(?:^|[\s:,[({=])\/Home(?![\w-])/;
/** Sources where a path needs no quotes (YAML projects, Wren comments). */
const UNQUOTED = [".wap", ".wren", ".wrench"];

/**
 * The lines of one source that quote a /Home path — or, with `unquoted`
 * (a YAML or Wren source), name one unquoted at the start of a token.
 * @param {string} source
 * @param {{ unquoted?: boolean }} [options]
 * @returns {{ line: number; text: string }[]}
 */
export function findHomePaths(source, options = {}) {
  /** @type {{ line: number; text: string }[]} */
  const hits = [];
  source.split("\n").forEach((text, index) => {
    if (HOME.test(text) || (options.unquoted && UNQUOTED_HOME.test(text)))
      hits.push({ line: index + 1, text: text.trim() });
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
      const unquoted = UNQUOTED.some((ext) => path.endsWith(ext));
      const hits = findHomePaths(readFileSync(path, "utf8"), { unquoted });
      if (hits.length) found.set(rel, hits);
    }
  }
  return found;
}

if (import.meta.main) {
  const errors = [];
  for (const [file, hits] of scan())
    for (const hit of hits)
      errors.push(
        `${file}:${String(hit.line)}: hard-coded /Home path — ask folder()/appDataFolder() (sdk/system/files.ts): ${hit.text}`,
      );
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exit(1);
  }
  console.log("✓ home-paths gate: no hard-coded /Home paths.");
}
