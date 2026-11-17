#!/usr/bin/env bun
// Mechanical cb/tk → yore rename pass. See docs/yore-rename-plan.md.
// Excludes vendor/, blog/, node_modules/, .git/, this script's own allowlist.

import { readdir, readFile, writeFile, stat } from "fs/promises";
import { join, relative } from "path";

const ROOT = new URL("..", import.meta.url).pathname;

const SKIP_DIRS = new Set([
  "vendor",
  "blog",
  "node_modules",
  ".git",
  ".screenshots",
  "shots",
  "dist",
  ".cursor",
]);

const EXT = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".css",
  ".html",
  ".md",
  ".json",
  ".svg",
  ".txt",
  ".yml",
  ".yaml",
]);

// Files we touch even under otherwise-skipped trees, or skip explicitly.
const SKIP_FILES = new Set([
  "scripts/yore-rename-pass.mjs",
  // Historical design docs keep old names as archaeology.
]);

/** @param {string} rel */
function shouldSkipPath(rel) {
  if (SKIP_FILES.has(rel)) return true;
  const parts = rel.split("/");
  if (parts.some((p) => SKIP_DIRS.has(p))) return true;
  // Don't rewrite the rename plan's "today" column mid-edit — we'll refresh it after.
  return false;
}

/** @param {string} dir @returns {AsyncGenerator<string>} */
async function* walk(dir) {
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    const rel = relative(ROOT, full);
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      yield* walk(full);
    } else if (ent.isFile()) {
      const dot = ent.name.lastIndexOf(".");
      const ext = dot >= 0 ? ent.name.slice(dot) : "";
      if (!EXT.has(ext) && ent.name !== "CLAUDE.md" && ent.name !== "AGENTS.md") continue;
      if (shouldSkipPath(rel)) continue;
      yield full;
    }
  }
}

/** @param {string} src */
function transform(src) {
  let out = src;
  // Order matters: longer / more specific first where needed.
  out = out.replaceAll("surf.internal", "yore.internal");
  out = out.replaceAll("surf://", "yore://");
  out = out.replaceAll("/mnt/pc", "/mnt/yore");
  // Toolkit window button prefix (not matched by tk- alone).
  out = out.replaceAll("tkw-", "yorew-");
  out = out.replaceAll("tk-", "yore-");
  out = out.replaceAll("cb-", "yore-");
  // Dotted prefs / bus topics / debug flags. Avoid bare "cb" word (too many false hits).
  out = out.replaceAll("cb.", "yore.");
  // Collab room hash salt prefix used in invite crypto.
  out = out.replaceAll("yore-room|", "yore-room|"); // no-op if already via cb-room→yore-room
  // After cb- → yore-, cb-room became yore-room. Good.
  // Leave 9P mount tag "pcvfs" alone — guests/docs mount by that tag; rename
  // with guest init in a follow-up, not this pass.
  return out;
}

let nFiles = 0;
let nBytes = 0;
for await (const file of walk(ROOT)) {
  const before = await readFile(file, "utf8");
  const after = transform(before);
  if (after !== before) {
    await writeFile(file, after);
    nFiles++;
    nBytes += after.length - before.length;
  }
}

// Also rewrite a few live vendor boot comments/paths that guests actually use.
const vendorExtras = [
  "vendor/linux-wasm/runtime/boot.ts",
  "vendor/linux-wasm/runtime/ninep/server.ts",
];
for (const rel of vendorExtras) {
  const file = join(ROOT, rel);
  try {
    await stat(file);
  } catch {
    continue;
  }
  const before = await readFile(file, "utf8");
  const after = before.replaceAll("/mnt/pc", "/mnt/yore");
  if (after !== before) {
    await writeFile(file, after);
    nFiles++;
  }
}

console.log(`yore-rename-pass: updated ${String(nFiles)} files (Δ bytes ${String(nBytes)})`);
