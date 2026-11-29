// The TypeScript tree reorganization's old→new path map, as data the
// codemod (scripts/migrate-tree.mjs) and the two layering gates
// (scripts/check-public-imports.mjs, scripts/check-layer-direction.mjs) share.
// Plan: docs/superpowers/plans/2026-09-24-ts-tree-reorg.md § 2 and § 4.
//
// The map is docs/superpowers/plans/2026-09-24-ts-tree-map.json: areas in
// migration order, each a `{ old: new }` object. A key ending in "/" is a
// directory (every file under it keeps its sub-path); any other key is a file,
// and a file key carries its co-located tests (`<base>.test.ts`,
// `<base>-<x>.test.ts`, `<base>.<x>.fixture.ts`) unless a test is listed
// itself. The longest key wins, so an explicit file beats its directory.
//
// Pure (node:fs reads the map only): no git, no TypeScript, headless.

import { z } from "zod";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";

export const DEFAULT_MAP = "docs/superpowers/plans/2026-09-24-ts-tree-map.json";

/** A test or fixture that travels with the module its name starts with. */
export const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$|\.fixture\.[cm]?[jt]sx?$/;
/** A module a test can belong to. */
export const SOURCE_FILE = /\.([cm]?[jt]sx?)$/;

/**
 * @typedef {{ id: string, title: string, moves: Record<string, string>, applied?: boolean, review?: string[] }} Area
 * @typedef {{ areas: Area[] }} TreeMap
 */

// Keep extra metadata when the codemod writes the map back to disk.
const treeMapSchema = z.looseObject({
  areas: z.array(
    z.looseObject({
      id: z.string(),
      title: z.string(),
      moves: z.record(z.string(), z.string()),
      applied: z.boolean().optional(),
      review: z.array(z.string()).optional(),
    }),
  ),
});

/** @param {string} root @param {string} [mapPath] @returns {TreeMap} */
export function loadTreeMap(root, mapPath = DEFAULT_MAP) {
  const map = treeMapSchema.parse(JSON.parse(readFileSync(join(root, mapPath), "utf8")));
  validateMapShape(map);
  return map;
}

/** Shape errors that no tree state can excuse. @param {TreeMap} map */
export function validateMapShape(map) {
  const errors = [];
  /** @type {Map<string, string>} */
  const seenOld = new Map();
  for (const area of map.areas) {
    for (const [from, to] of Object.entries(area.moves)) {
      if (from.endsWith("/") !== to.endsWith("/"))
        errors.push(`area ${area.id}: ${from} → ${to}: a directory maps to a directory`);
      if (from.startsWith("/") || to.startsWith("/") || from.includes(".."))
        errors.push(`area ${area.id}: ${from} → ${to}: paths are repo-relative`);
      if (seenOld.has(from))
        errors.push(`area ${area.id}: ${from} is also mapped by area ${String(seenOld.get(from))}`);
      seenOld.set(from, area.id);
    }
  }
  if (errors.length) throw new Error(`tree map:\n  ${errors.join("\n  ")}`);
}

const baseOf = /** @param {string} name */ (/** @type {string} */ name) =>
  name.replace(SOURCE_FILE, "");

/**
 * The module a test file belongs to among `siblings` (file names in its
 * directory): the longest source basename its name starts with, followed by
 * "." or "-". @param {string} name @param {Iterable<string>} siblings
 */
export function testOwner(name, siblings) {
  if (!TEST_FILE.test(name)) return null;
  let best = null;
  for (const s of siblings) {
    if (s === name || TEST_FILE.test(s) || !SOURCE_FILE.test(s)) continue;
    const base = baseOf(s);
    if (
      (name.startsWith(`${base}.`) || name.startsWith(`${base}-`)) &&
      (!best || base.length > baseOf(best).length)
    )
      best = s;
  }
  return best;
}

/** The new name of test `name` whose owner `owner` moved to `ownerNew`. */
/** @param {string} name @param {string} owner @param {string} ownerNew */
export function followTest(name, owner, ownerNew) {
  const base = baseOf(owner);
  return posix.join(
    posix.dirname(ownerNew),
    baseOf(posix.basename(ownerNew)) + name.slice(base.length),
  );
}

/**
 * A textual mapper over every area: where `path` lives once the whole map is
 * applied, one step at a time (`step`) or to the end (`final`). Needs no file
 * list: a test follows the longest explicit file entry in its directory
 * (unlisted siblings cannot be seen, so a caller that has the file list should
 * prefer `testOwner`). @param {TreeMap} map
 */
export function createPathMapper(map) {
  /** @type {Map<string, {to: string, area: string}>} */
  const files = new Map();
  /** @type {{from: string, to: string, area: string}[]} */
  const dirs = [];
  /** @type {Map<string, string[]>} dir → explicit file names in it */
  const byDir = new Map();
  for (const area of map.areas) {
    for (const [from, to] of Object.entries(area.moves)) {
      if (from.endsWith("/")) dirs.push({ from, to, area: area.id });
      else {
        files.set(from, { to, area: area.id });
        const d = posix.dirname(from);
        byDir.set(d, [...(byDir.get(d) ?? []), posix.basename(from)]);
      }
    }
  }
  dirs.sort((a, b) => b.from.length - a.from.length);

  /** One step: the entry that claims `path` and where it sends it. */
  function stepEntry(/** @type {string} */ path) {
    const exact = files.get(path);
    if (exact) return { to: exact.to, area: exact.area, kind: "file", key: path };
    const name = posix.basename(path);
    const dir = posix.dirname(path);
    const owner = testOwner(name, byDir.get(dir) ?? []);
    const dirHit = dirs.find((d) => path.startsWith(d.from));
    if (owner) {
      const ownerPath = dir === "." ? owner : `${dir}/${owner}`;
      const ownerEntry = files.get(ownerPath);
      // A directory entry deeper than the owner's own dir is more specific.
      if (ownerEntry && !(dirHit && dirHit.from.length > dir.length + 1))
        return {
          to: followTest(name, owner, ownerEntry.to),
          area: ownerEntry.area,
          kind: "test",
          key: ownerPath,
        };
    }
    if (dirHit)
      return {
        to: dirHit.to + path.slice(dirHit.from.length),
        area: dirHit.area,
        kind: "dir",
        key: dirHit.from,
      };
    return null;
  }

  return {
    stepEntry,
    step: (/** @type {string} */ path) => stepEntry(path)?.to ?? path,
    /** Apply entries until nothing claims the path (js/chirp/ → js/apps/… → apps/…). */
    final(/** @type {string} */ path) {
      let p = path;
      for (let i = 0; i < 8; i++) {
        const next = stepEntry(p)?.to;
        if (!next || next === p) return p;
        p = next;
      }
      throw new Error(`tree map: ${path} maps in a cycle`);
    },
  };
}

/**
 * The Wren module a TypeScript module's classes are imported from. Kept in
 * step with js/wren/gen/module-path.ts (the generator's own copy): the path,
 * extension dropped, a leading js/ or sdk/ dropped, a trailing /index dropped.
 */
/** @param {string} tsPath */
export function wrenModulePath(tsPath) {
  const path = tsPath.replace(/\.(ts|tsx|js|mjs)$/, "").replace(/^(js|sdk)\//, "");
  return path.replace(/\/index$/, "");
}
