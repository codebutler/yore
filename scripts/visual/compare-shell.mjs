#!/usr/bin/env node
/** @import * as ZodTypes from "zod" */
/** @import * as ShellManifestTypes from "./shell-manifest.mjs" */

// Capture two revisions with isolated agent-browser sessions, then run the
// repository's existing browser-independent PNG diff and a strict manifest
// geometry/style comparison.

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { shellManifestSchema } from "./shell-manifest.mjs";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const captureScript = join(root, "scripts", "visual", "capture-shell.mjs");
const visualDir = join(root, "scripts", "visual");
const cli = join(root, "node_modules", ".bin", "agent-browser");

function usage(message) {
  throw new Error(
    `${String(message)}\nUsage: bun scripts/visual/compare-shell.mjs --before-url URL --after-url URL --out DIR [--user NAME] [--apps ID[,ID...]|all] [--scenes all|apps|secondary]`,
  );
}

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {Record<string, string | undefined>} */
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) usage(`Unexpected argument: ${String(token)}`);
    const key = token.slice(2);
    if (key === "help") {
      console.log(
        "Usage: compare-shell.mjs --before-url URL --after-url URL --out DIR [--user NAME] [--apps ID[,ID...]|all] [--scenes all|apps|secondary]",
      );
      process.exit(0);
    }
    const value = argv[++i];
    if (!value || value.startsWith("--")) usage(`Missing value for --${key}`);
    args[key] = value;
  }
  const before = args["before-url"] || args.before;
  const after = args["after-url"] || args.after;
  if (!before) usage("--before-url is required");
  if (!after) usage("--after-url is required");
  if (!args.out) usage("--out is required");
  return {
    before,
    after,
    out: resolve(args.out),
    beforeSession: args["before-session"],
    afterSession: args["after-session"],
    user: args.user,
    apps: args.apps,
    scenes: args.scenes,
  };
}

/** @param {string} prefix */
function sessionId(prefix) {
  const uniquePrefix = `${prefix}-${String(process.pid)}-${String(Date.now())}`;
  const result = spawnSync(
    cli,
    ["session", "id", "--scope", "worktree", "--prefix", uniquePrefix],
    {
      cwd: root,
      encoding: "utf8",
    },
  );
  if (result.status !== 0)
    throw new Error(`Could not create agent-browser session: ${result.stderr}`);
  return result.stdout.trim();
}

/** @param {string} url
 * @param {string} out
 * @param {string} session
 * @param {string} user
 * @param {string | undefined} apps
 * @param {string | undefined} scenes */
function capture(url, out, session, user, apps, scenes) {
  mkdirSync(out, { recursive: true });
  const captureArgs = ["--url", url, "--out", out, "--session", session, "--user", user];
  if (apps) captureArgs.push("--apps", apps);
  if (scenes) captureArgs.push("--scenes", scenes);
  const result = spawnSync(process.execPath, [captureScript, ...captureArgs], {
    cwd: root,
    encoding: "utf8",
    stdio: "inherit",
  });
  if (result.status !== 0) throw new Error(`capture failed for ${url}`);
}

/** @param {string} before
 * @param {string} after
 * @param {string} diff */
function runPngDiff(before, after, diff) {
  const result = spawnSync(
    process.execPath,
    [join(root, "scripts", "visual", "png-diff.mjs"), before, after, diff],
    { cwd: root, encoding: "utf8", stdio: "inherit" },
  );
  if (result.status !== 0) throw new Error(`png-diff failed with exit ${String(result.status)}`);
}

function ensureVisualDependencies() {
  // png-diff.mjs is spawned with cwd: root, so the root devDependency is what it
  // actually resolves. The scripts/visual/node_modules copy is only a fallback
  // for running these scripts from inside scripts/visual; it has no committed
  // lockfile (see scripts/visual/.gitignore), so the install must not be frozen.
  if (existsSync(join(root, "node_modules", "pixelmatch", "package.json"))) return;
  if (existsSync(join(visualDir, "node_modules", "pixelmatch", "package.json"))) return;
  console.log("installing scripts/visual dependencies");
  const result = spawnSync("bun", ["install"], {
    cwd: visualDir,
    encoding: "utf8",
    stdio: "inherit",
  });
  if (result.status !== 0) throw new Error("could not install scripts/visual dependencies");
}

const FULL_STYLE_SURFACES = new Set([
  "taskbar",
  "tasks",
  "quickItems",
  "quickIcons",
  "menuIcons",
  "contextMenu",
  "contextRows",
  "butler",
  "butlerChevron",
  "toolbarApp",
  "toolbar",
  "toolbarChildren",
  "appWindow",
]);

/** @type {Partial<Record<string, string[]>>} */
const SELECTED_STYLE_KEYS = {
  desktopCells: ["backgroundColor"],
};

/** @param {string} name
 * @param {ZodTypes.infer<typeof ShellManifestTypes.shellSurfaceSchema>} surface */
function comparableSurface(name, surface) {
  const styleKeys = FULL_STYLE_SURFACES.has(name) ? null : (SELECTED_STYLE_KEYS[name] ?? []);
  const boxes = surface.boxes.map((box) => {
    const comparable = {
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
    };
    if (styleKeys === null) comparable.styles = box.styles;
    else if (styleKeys.length)
      comparable.styles = Object.fromEntries(styleKeys.map((key) => [key, box.styles[key]]));
    return comparable;
  });
  boxes.sort(
    (left, right) =>
      left.x - right.x ||
      left.y - right.y ||
      left.width - right.width ||
      left.height - right.height ||
      JSON.stringify(left).localeCompare(JSON.stringify(right)),
  );
  return { count: surface.count, boxes };
}

/** @param {string} beforePath
 * @param {string} afterPath */
function compareManifests(beforePath, afterPath) {
  const before = shellManifestSchema.parse(JSON.parse(readFileSync(beforePath, "utf8")));
  const after = shellManifestSchema.parse(JSON.parse(readFileSync(afterPath, "utf8")));
  const mismatches = [];
  const sceneNames = [
    ...new Set([...Object.keys(before.scenes || {}), ...Object.keys(after.scenes || {})]),
  ].sort();
  for (const scene of sceneNames) {
    const beforeScene = before.scenes?.[scene];
    const afterScene = after.scenes?.[scene];
    if (!beforeScene || !afterScene) {
      mismatches.push(`${scene}: scene ${beforeScene ? "removed" : "added"}`);
      continue;
    }
    const beforeSurfaces = beforeScene.surfaces || {};
    const afterSurfaces = afterScene.surfaces || {};
    const surfaces = [
      ...new Set([...Object.keys(beforeSurfaces), ...Object.keys(afterSurfaces)]),
    ].sort();
    for (const surface of surfaces) {
      const left = beforeSurfaces[surface];
      const right = afterSurfaces[surface];
      if (!left || !right) {
        mismatches.push(`${scene}/${surface}: surface ${left ? "removed" : "added"}`);
        continue;
      }
      if (
        JSON.stringify(comparableSurface(surface, left)) !==
        JSON.stringify(comparableSurface(surface, right))
      ) {
        mismatches.push(
          `${scene}/${surface}: ${String(left.count)} → ${String(right.count)} elements or geometry/style changed`,
        );
      }
    }
  }
  const appIds = [
    ...new Set([...Object.keys(before.apps || {}), ...Object.keys(after.apps || {})]),
  ].sort();
  for (const id of appIds) {
    const beforeApp = before.apps?.[id];
    const afterApp = after.apps?.[id];
    if (!beforeApp || !afterApp) {
      mismatches.push(`apps/${id}: disposition ${beforeApp ? "removed" : "added"}`);
      continue;
    }
    if (beforeApp.kind !== afterApp.kind || beforeApp.status !== afterApp.status) {
      mismatches.push(
        `apps/${id}: ${beforeApp.kind}/${beforeApp.status} → ${afterApp.kind}/${afterApp.status}`,
      );
    }
  }
  return { before, after, mismatches };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!existsSync(cli))
    throw new Error("agent-browser is not installed locally; run `bun install` first");
  const beforeDir = join(args.out, "before");
  const afterDir = join(args.out, "after");
  const diffDir = join(args.out, "diff");
  ensureVisualDependencies();
  const beforeSession = args.beforeSession || sessionId("pc-visual-before");
  const afterSession = args.afterSession || sessionId("pc-visual-after");
  // Every comparison gets a fresh filesystem/profile namespace, shared by the
  // two revisions. Reusing the default account made package-install state from
  // an earlier run leak into only one side of later comparisons.
  const user = args.user || `Visual-${String(process.pid)}-${Date.now().toString(36)}`;

  console.log(`before: ${String(args.before)}\nsession: ${beforeSession}`);
  capture(args.before, beforeDir, beforeSession, user, args.apps, args.scenes);
  console.log(`after: ${String(args.after)}\nsession: ${afterSession}`);
  capture(args.after, afterDir, afterSession, user, args.apps, args.scenes);
  console.log("running PNG diff");
  runPngDiff(beforeDir, afterDir, diffDir);

  const comparison = compareManifests(
    join(beforeDir, "manifest.json"),
    join(afterDir, "manifest.json"),
  );
  if (comparison.mismatches.length === 0) {
    console.log("manifest geometry/styles: EXACT");
    return;
  }
  console.log(`manifest geometry/styles: ${String(comparison.mismatches.length)} MISMATCH(ES)`);
  for (const mismatch of comparison.mismatches) console.log(`- ${mismatch}`);
  process.exitCode = 1;
}

main();
