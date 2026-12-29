#!/usr/bin/env bun
// Platform seam gate.
//
// A host seam is a `bind*` function exported from sdk/platform/ or
// sdk/system/. shell/platforms/seams.ts lists every one with the way each
// platform root binds it. This gate fails, naming the file and function, when
// - an exported `bind*` has no entry (and is not excluded below);
// - an entry or exclusion names a function that no longer exists;
// - a YoreOS host adapter (shell/, scripts/native/desktop*.ts, scripts/native/linux/desktop.ts) binds a seam
//   its entry does not list it for, or a listed adapter no longer binds it;
// - a platform root (shell/platforms/) binds a seam other than through
//   `bindSeam("<seam>", …)`, or binds one that YoreOS's adapters bind too
//   (bound twice: the second bind throws "already bound");
// - a tool or probe outside those binds a seam and is not named below.
// What each root binds at run time is held to the `owner` column by
// shell/platforms/seams.test.ts, which boots both roots with fakes.
// Wired into `bun run typecheck`.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript-api";

/**
 * `bind*` exports that are not host seams: the shared code that owns them
 * binds them itself, so no platform root chooses what fills them.
 * @type {Readonly<Record<string, { module: string; reason: string }>>}
 */
export const EXCLUDED = {
  bindAppEditorWorkers: {
    module: "sdk/system/apps/internal/worker/editor-worker-factories.ts",
    reason: "the app worker's factories bind it inside the worker's own realm",
  },
  bindAppEntryLoader: {
    module: "sdk/system/apps/internal/worker/app-entry-loader.ts",
    reason: "a packaged app worker entry binds it inside the worker's own realm",
  },
  bindAppWorkers: {
    module: "sdk/system/apps/internal/worker/worker-factories.ts",
    reason: "the app worker entry binds it inside the worker's own realm",
  },
  bindClusterDrag: {
    module: "sdk/system/windows/internal/cluster.ts",
    reason: "the window mounts bind it as part of the window system",
  },
  bindDomInputOwner: {
    module: "sdk/platform/renderer/dom/input-owner.ts",
    reason: "the DOM renderer's dialog host binds it inside the renderer",
  },
  bindFallbackBootPresentation: {
    module: "sdk/platform/boot-presentation.ts",
    reason: "bindBrowserBootPresentation binds it as part of the browser's boot curtain",
  },
  bindMaskJobScheduler: {
    module: "sdk/platform/renderer/skia-mask-jobs.ts",
    reason: "bindRendererWebWorkers binds it as part of the renderer's workers",
  },
  bindPainterWorkerRuntime: {
    module: "sdk/platform/drawing/painter-worker-service.ts",
    reason: "the painter worker entry binds it inside the worker's own realm",
  },
  bindProgramHistory: {
    module: "sdk/system/windows/internal/program-history.ts",
    reason: "the window actions bind it as part of the window system",
  },
  bindRendererWebWorkers: {
    module: "sdk/platform/renderer/renderer-worker-web-bindings.ts",
    reason: "bindModuleWorkerFactory binds it as part of the worker factory",
  },
  bindTestStorage: {
    module: "sdk/platform/storage-test-fixture.ts",
    reason: "a test fixture",
  },
  bindVfsFolders: {
    module: "sdk/system/testing/internal/folders.ts",
    reason: "a test fixture",
  },
  bindWebAudioGraph: {
    module: "sdk/platform/web-audio.ts",
    reason: "bindAudioEnvironmentHost and the audio graph worker bind it themselves",
  },
  bindWindowFrameActions: {
    module: "sdk/system/windows.ts",
    reason: "the window mounts bind it as part of the window system",
  },
  bindWindowGestures: {
    module: "sdk/system/windows/internal/index.ts",
    reason: "the window mounts bind it as part of the window system",
  },
};

/**
 * Compositions outside the platform roots and YoreOS's host adapters that
 * bind seams for themselves: tests' fixtures, probes, benchmarks, tools,
 * worker entries, and Linux's login screen, which runs no app. They are not platforms, so the registry does not describe
 * them; they are named here so a new one is a decision.
 */
export const TOOLS = [
  "scripts/bench-wren-bulk-lists.ts",
  "scripts/bench-wren.mjs",
  "scripts/e2e/fixtures/canvas-keyboard-owner.mjs",
  "scripts/e2e/fixtures/dom-owner.ts",
  "scripts/e2e/retained-terminal-surface.mjs",
  "scripts/native/linux/login.ts",
  "scripts/native/scriptc/generated-bindings-check.ts",
  "scripts/native/scriptc/glyphs/app.ts",
  "scripts/native/scriptc/standalone/bun-app-worker.ts",
  "scripts/native/scriptc/standalone/bun-desktop-wren-worker.ts",
  "scripts/native/scriptc/standalone/bun-wren-worker.ts",
  "scripts/native/scriptc/standalone/reduced-wren-check.ts",
  "scripts/native/scriptc/standalone/wren-session-check.ts",
  "scripts/native/scriptc/standalone/wren-worker.ts",
  "scripts/native/service-storage-child.ts",
  "scripts/poc/wren-gen.poc.ts",
  "scripts/poc/wrench-scene-bench.poc.mjs",
  "scripts/test-preload.js",
  "shell/platforms/linux-netd/page-worker.ts",
];

const SEAM_DIRS = ["sdk/platform", "sdk/system"];
const ROOTS = "shell/platforms/";
const YOREOS_ROOT = "shell/platforms/yoreos.ts";
const BIND = /^bind[A-Z]/;
const SOURCE = /\.(?:ts|tsx|mjs|js)$/;
const TEST = /\.test\.(?:ts|tsx|mjs|js)$|\.typecheck\.ts$/;

/** @param {string} file @param {string} text */
function parse(file, text) {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
}

/** @param {ts.Node} node */
function exported(node) {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  );
}

/**
 * The `bind*` functions a module exports itself: exported function
 * declarations, exported consts, and local `export { … }` lists. A
 * re-export from another module belongs to that module.
 * @param {string} source
 * @returns {string[]}
 */
export function findBindExports(source) {
  const file = parse("module.ts", source);
  /** @type {string[]} */
  const names = [];
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && exported(statement))
      names.push(statement.name.text);
    else if (ts.isVariableStatement(statement) && exported(statement)) {
      for (const declaration of statement.declarationList.declarations)
        if (ts.isIdentifier(declaration.name)) names.push(declaration.name.text);
    } else if (
      ts.isExportDeclaration(statement) &&
      !statement.moduleSpecifier &&
      !statement.isTypeOnly &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    ) {
      for (const element of statement.exportClause.elements) names.push(element.name.text);
    }
  }
  return [...new Set(names.filter((name) => BIND.test(name)))];
}

/**
 * Every call of one of `seams` in a source, and whether it sits inside a
 * `bindSeam("<same seam>", …)` call.
 * @param {string} source
 * @param {ReadonlySet<string>} seams
 * @returns {{ seam: string; line: number; recorded: boolean }[]}
 */
export function findSeamCalls(source, seams) {
  const file = parse("source.ts", source);
  /** @type {{ seam: string; line: number; recorded: boolean }[]} */
  const calls = [];
  /** @type {string[]} */
  const recording = [];
  /** @param {ts.Node} node */
  function visit(node) {
    let pushed = false;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text;
      if (seams.has(name)) {
        calls.push({
          seam: name,
          line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
          recorded: recording.includes(name),
        });
      }
      const first = node.arguments[0];
      if (name === "bindSeam" && first && ts.isStringLiteralLike(first)) {
        recording.push(first.text);
        pushed = true;
      }
    }
    ts.forEachChild(node, visit);
    if (pushed) recording.pop();
  }
  visit(file);
  return calls;
}

/** @param {string} root @param {string} dir @returns {string[]} */
function sources(root, dir) {
  const at = join(root, dir);
  if (!existsSync(at)) return [];
  /** @type {string[]} */
  const out = [];
  for (const name of readdirSync(at).sort()) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const path = join(at, name);
    if (statSync(path).isDirectory()) out.push(...sources(root, join(dir, name)));
    else if (SOURCE.test(name) && !TEST.test(name)) out.push(relative(root, path));
  }
  return out;
}

/**
 * @typedef {{ seam: string; module: string; owner: Record<string, string>;
 *   adapters?: readonly string[]; unbound?: string }} Entry
 * @param {{ root: string; seams: readonly Entry[];
 *   excluded: Readonly<Record<string, { module: string; reason: string }>>;
 *   tools: readonly string[] }} options
 * @returns {string[]}
 */
export function checkSeams({ root, seams, excluded, tools }) {
  /** @type {string[]} */
  const failures = [];
  const read = (/** @type {string} */ file) => readFileSync(join(root, file), "utf8");

  // What the tree exports.
  /** @type {Map<string, string>} key: module + seam */
  const found = new Map();
  for (const dir of SEAM_DIRS)
    for (const file of sources(root, dir))
      for (const name of findBindExports(read(file))) found.set(`${file} ${name}`, name);

  /** @type {Set<string>} */
  const listed = new Set();
  for (const entry of seams) {
    const key = `${entry.module} ${entry.seam}`;
    if (listed.has(key)) failures.push(`shell/platforms/seams.ts: ${entry.seam} is listed twice`);
    listed.add(key);
    if (!found.has(key))
      failures.push(`${entry.module}: ${entry.seam} no longer exists (shell/platforms/seams.ts)`);
    if (
      entry.unbound &&
      entry.owner["macos-app"] !== "unavailable" &&
      entry.owner["ios-app"] !== "unavailable" &&
      entry.owner["linux-app"] !== "unavailable"
    )
      failures.push(`shell/platforms/seams.ts: ${entry.seam} is unbound but not unavailable`);
    if (entry.adapters?.length && entry.owner.yoreos === "unavailable")
      failures.push(`shell/platforms/seams.ts: ${entry.seam} has adapters but is unavailable`);
  }
  for (const [seam, { module }] of Object.entries(excluded)) {
    const key = `${module} ${seam}`;
    if (listed.has(key))
      failures.push(`scripts/check-platform-seams.mjs: ${seam} is both listed and excluded`);
    listed.add(key);
    if (!found.has(key))
      failures.push(`${module}: ${seam} no longer exists (check-platform-seams.mjs EXCLUDED)`);
  }
  for (const [key, name] of found)
    if (!listed.has(key))
      failures.push(
        `${key.slice(0, key.length - name.length - 1)}: ${name} is a host seam with no entry in shell/platforms/seams.ts`,
      );

  // Who binds them.
  const seamNames = new Set(seams.map((entry) => entry.seam));
  const excludedNames = new Set(Object.keys(excluded));
  const all = new Set([...seamNames, ...excludedNames]);
  const byName = new Map(seams.map((entry) => [entry.seam, entry]));
  const hostFiles = [
    ...sources(root, "shell"),
    ...sources(root, "scripts").filter((file) =>
      /^scripts\/native\/(?:desktop[^/]*|linux\/desktop)\.ts$/.test(file),
    ),
  ];
  const isRoot = (/** @type {string} */ file) => file.startsWith(ROOTS);
  /** @type {Map<string, Set<string>>} seam → host files that call it */
  const boundBy = new Map();
  for (const file of hostFiles) {
    // A worker entry beside a root binds what its own realm has.
    if (tools.includes(file)) continue;
    const calls = findSeamCalls(read(file), all);
    for (const call of calls) {
      const where = `${file}:${String(call.line)}`;
      if (excludedNames.has(call.seam)) {
        failures.push(`${where}: binds ${call.seam}, which the gate excludes as internal`);
      } else if (isRoot(file)) {
        if (!call.recorded)
          failures.push(`${where}: a root binds ${call.seam} without bindSeam("${call.seam}", …)`);
        if (file === YOREOS_ROOT && byName.get(call.seam)?.adapters?.length)
          failures.push(
            `${where}: ${call.seam} is bound by the YoreOS root and by its adapters (bound twice)`,
          );
      } else {
        const set = boundBy.get(call.seam) ?? new Set();
        set.add(file);
        boundBy.set(call.seam, set);
        if (!byName.get(call.seam)?.adapters?.includes(file))
          failures.push(
            `${where}: binds ${call.seam}, but seams.ts does not list it as an adapter`,
          );
      }
    }
  }
  for (const entry of seams)
    for (const adapter of entry.adapters ?? []) {
      if (boundBy.get(entry.seam)?.has(adapter)) continue;
      // An adapter outside the scanned host files (a browser realization
      // under sdk/) is checked directly.
      if (
        !hostFiles.includes(adapter) &&
        existsSync(join(root, adapter)) &&
        findSeamCalls(read(adapter), new Set([entry.seam])).length
      )
        continue;
      failures.push(`${adapter}: no longer binds ${entry.seam} (shell/platforms/seams.ts)`);
    }

  // Everyone else.
  for (const file of sources(root, "scripts")) {
    if (hostFiles.includes(file) || tools.includes(file)) continue;
    for (const call of findSeamCalls(read(file), all))
      failures.push(
        `${file}:${String(call.line)}: binds ${call.seam}; name it in TOOLS (scripts/check-platform-seams.mjs) or make it a platform root`,
      );
  }
  for (const tool of tools)
    if (!existsSync(join(root, tool)))
      failures.push(`${tool}: no longer exists (check-platform-seams.mjs TOOLS)`);
  return failures;
}

if (import.meta.main) {
  const root = new URL("..", import.meta.url).pathname;
  const registry = /** @type {{ SEAMS: readonly Entry[] }} */ (
    await import(pathToFileURL(join(root, "shell/platforms/seams.ts")).href)
  );
  const failures = checkSeams({ root, seams: registry.SEAMS, excluded: EXCLUDED, tools: TOOLS });
  if (failures.length) {
    console.error(`check-platform-seams: ${String(failures.length)} problem(s)`);
    for (const failure of failures) console.error(`  ${failure}`);
    process.exit(1);
  }
  console.log(
    `check-platform-seams: ${String(registry.SEAMS.length)} seams, ${String(Object.keys(EXCLUDED).length)} excluded, ok`,
  );
}
