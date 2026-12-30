import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize, resolve } from "node:path";
import { z } from "zod";

// Legacy migration fixture list kept for backwards compatibility while main's
// ci.yml still passes CI_MIGRATION_TESTS instead of CI_CHANGED_FILES_PATH.
const migrationFixtures = new Set([
  "scripts/migrate-tree.test.js",
  "scripts/migrate-toolkit-class-imports.test.js",
  "scripts/migrate-text-widgets.test.js",
  "scripts/migrate-button-widgets.test.js",
  "scripts/migrate-box-widgets.test.js",
]);

const TEST_FILE_RE = /\.(test|spec)\.(ts|tsx|js|mjs|cjs)$/;
const JS_FILE_RE = /\.(ts|tsx|js|mjs|cjs)$/;
const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".screenshots",
  "shots",
  "dist",
  "target",
  ".cache",
]);

// Any change to these files can alter test execution, resolution, or global
// dependencies across the entire repository, so PRs fall back to the full suite.
const FULL_SUITE_EXACT = new Set([
  "package.json",
  "bun.lock",
  "bun.lockb",
  "bunfig.toml",
  "jsconfig.json",
  "scripts/test.mjs",
  "scripts/test-sharded.mjs",
  "scripts/test-selection.mjs",
  "scripts/test-preload.js",
  "scripts/test-crash-report.mjs",
  "scripts/test-idle-watchdog.mjs",
]);

/** @param {string} file */
function isFullSuiteTrigger(file) {
  if (FULL_SUITE_EXACT.has(file)) return true;
  if (/^tsconfig[^/]*\.json$/.test(file)) return true;
  if (file.startsWith("patches/")) return true;
  return false;
}

// Host bindings wired by scripts/test-preload.js: a change in a host
// implementation affects every test that transitively imports its seam.
/** @type {readonly (readonly [string, string])[]} */
const PRELOAD_SEAM_EDGES = [
  ["sdk/platform/engine-wasm.ts", "sdk/platform/wasm.ts"],
  ["sdk/platform/stream-compression.ts", "sdk/platform/compression.ts"],
  ["sdk/platform/vendors/jspdf-export-host.ts", "sdk/platform/pdf-export.ts"],
  [
    "sdk/system/packages/internal/program-disc-installer.ts",
    "sdk/system/program/internal/disc-installer.ts",
  ],
  ["scripts/native/worker-factories.ts", "shell/desktop-worker-factories.ts"],
];

// Repo-walking and contract tests that scan directories with readdirSync rather
// than importing individual targets. Targets can be test files or shared test
// helpers (like sdk/wren/corpus.test.ts) whose importers propagate via the graph.
/** @type {readonly { match: (file: string) => boolean, targets?: readonly string[], prefixes?: readonly string[] }[]} */
const CONTRACT_RULES = [
  {
    match: (f) => f.startsWith("apps/"),
    targets: [
      "apps/toolbar-rule.test.ts",
      "sdk/system/vnet/internal/neighbor-ports-rule.test.ts",
      "sdk/gui/focus-ring-rule.test.ts",
      "sdk/wren/gen/no-hidden.test.ts",
      "scripts/toolkit-migration-contract.test.js",
    ],
  },
  {
    match: (f) => f.startsWith("sdk/"),
    targets: [
      "sdk/system/vnet/internal/neighbor-ports-rule.test.ts",
      "sdk/gui/focus-ring-rule.test.ts",
      "sdk/wren/gen/no-hidden.test.ts",
      "sdk/wren/gen/not-generated.test.ts",
      "scripts/toolkit-migration-contract.test.js",
    ],
  },
  {
    match: (f) => f.startsWith("shell/"),
    targets: [
      "sdk/system/vnet/internal/neighbor-ports-rule.test.ts",
      "sdk/gui/focus-ring-rule.test.ts",
      "sdk/wren/gen/no-hidden.test.ts",
      "scripts/toolkit-migration-contract.test.js",
    ],
  },
  {
    match: (f) => f.startsWith("sdk/gui/"),
    targets: ["sdk/gui/setter-readers.test.ts"],
  },
  {
    // The documentation and blog site renders these and follows every link.
    // It reads blog/ too, but a post selects no tests: the nightly run checks it.
    match: (f) =>
      f === "README.md" ||
      f.startsWith("docs/") ||
      f.startsWith("vendor/wren-docs/") ||
      /^apps\/[^/]+\/(help\.md|[^/]+\.wap)$/.test(f),
    targets: ["scripts/site/build.test.ts"],
  },
  {
    match: (f) => f.startsWith("apps/") && f.endsWith(".wap"),
    targets: [
      "apps/wap-apps.test.ts",
      "sdk/wren/corpus.test.ts",
      "shell/native-app-table.test.ts",
      "shell/wrap-app-manifest.test.ts",
      "shell/wrap-app-provider.test.ts",
    ],
  },
  {
    match: (f) =>
      f.startsWith("docs/wren/") ||
      f === "docs/buzz-scripting.md" ||
      f === "docs/cross-app-scripting.md" ||
      /^apps\/[^/]+\/help\.md$/.test(f) ||
      f.startsWith("apps/wrench/samples/") ||
      f.startsWith("sdk/wren/stdlib/"),
    targets: ["sdk/wren/corpus.test.ts", "apps/help/reference.test.ts"],
  },
  {
    // Public SDK surface and app Wren bridges feed Help's examples, API
    // reference catalog, and generated Wren bindings.
    match: (f) =>
      (/^sdk\/(std|gui|system|net|lib)\//.test(f) &&
        f.endsWith(".ts") &&
        !f.includes("/internal/") &&
        !TEST_FILE_RE.test(f)) ||
      /^apps\/[^/]+\/wren\.ts$/.test(f),
    targets: [
      "apps/help/ts-examples.test.ts",
      "apps/help/wren-examples.test.ts",
      "apps/help/reference.test.ts",
      "sdk/wren/generated-bindings-source.ts",
    ],
  },
  {
    match: (f) =>
      f === "sdk/wren/full-generated-bindings.ts" || f.startsWith("sdk/wren/generated/"),
    targets: ["sdk/wren/generated-bindings-source.ts"],
  },
  {
    match: (f) => f.startsWith("sdk/platform/native/"),
    prefixes: ["sdk/platform/native/", "scripts/native/"],
  },
  {
    match: (f) => f.startsWith("scripts/native/") && !JS_FILE_RE.test(f),
    prefixes: ["scripts/native/"],
  },
  {
    match: (f) => f.startsWith("test-fixtures/wrench/"),
    prefixes: ["apps/wrench/", "sdk/wren/"],
  },
  {
    match: (f) => f === "docs/superpowers/plans/2026-09-24-ts-tree-map.json",
    targets: ["scripts/migrate-tree.test.js", "scripts/tree-gates.test.js"],
  },
  {
    match: (f) => /^\.oxlintrc(\.[^/]+)?\.json$/.test(f),
    targets: ["scripts/lint-config.test.mjs"],
  },
  {
    match: (f) => f.startsWith(".github/workflows/"),
    targets: ["scripts/workflows.test.mjs"],
  },
  {
    match: (f) =>
      f.startsWith("infra/production/") || f === ".github/workflows/deploy-cloudflare.yml",
    prefixes: ["infra/production/"],
  },
  // Standalone/native integration tests that load specific apps by id through
  // shell/app-table.ts (kept explicitly since lazy manifest thunks do not fan
  // out every app's internal edits into the global app table).
  {
    match: (f) => f.startsWith("apps/glyphs/"),
    targets: ["scripts/native/scriptc/glyphs-graph.test.mjs"],
    prefixes: [
      "scripts/native/scriptc/standalone/",
      "scripts/native/scriptc/glyphs/",
      "scripts/native/scriptc/glyphs-acceptance/",
    ],
  },
  {
    match: (f) => f.startsWith("apps/calc/") || f.startsWith("apps/tasks/"),
    prefixes: ["scripts/native/scriptc/standalone/"],
  },
  {
    match: (f) => f.startsWith("apps/page/"),
    targets: [
      "scripts/native/page-gpu.test.ts",
      "scripts/native/page-editing-gpu.test.ts",
      "scripts/native/page-clipboard-gpu.test.ts",
    ],
  },
  {
    match: (f) => f.startsWith("apps/filer/"),
    targets: ["scripts/native/filer-workflows-gpu.test.ts"],
  },
  {
    match: (f) => f.startsWith("apps/cam/"),
    targets: ["scripts/native/cam-fake-gpu.test.ts"],
  },
  {
    match: (f) => f.startsWith("apps/teapot/"),
    targets: ["scripts/native/teapot-gpu.test.ts"],
  },
  {
    match: (f) => f.startsWith("apps/milkdrop/"),
    targets: ["scripts/native/milkdrop-gpu.test.ts"],
  },
];

// If scoped selection would run at least this fraction of the suite, prefer
// the original directory arguments and standard 4-shard execution.
const FULL_SUITE_THRESHOLD = 0.75;

const changedFilesSchema = z.object({
  truncated: z.boolean().optional(),
  files: z.array(z.string()),
});

/** @param {string} raw */
function normalizeRepoPath(raw) {
  return raw.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
}

/** @param {string} root */
function scanRepoTree(root) {
  /** @type {Set<string>} */
  const files = new Set();
  /** @type {Set<string>} */
  const dirs = new Set();
  /** @param {string} absDir @param {string} relDir */
  const walk = (absDir, relDir) => {
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        const nextRel = relDir ? `${relDir}/${entry.name}` : entry.name;
        dirs.add(nextRel);
        walk(join(absDir, entry.name), nextRel);
      } else if (entry.isFile()) {
        const nextRel = relDir ? `${relDir}/${entry.name}` : entry.name;
        files.add(nextRel);
      }
    }
  };
  walk(root, "");
  return { files, dirs };
}

/** Expand requested test paths (directories and files) into concrete suite test files.
 * @param {string[]} requestedPaths
 * @param {string} root
 * @returns {string[]} */
export function discoverSuiteTests(requestedPaths, root) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const raw of requestedPaths) {
    const rel = normalizeRepoPath(raw);
    if (!rel) continue;
    const abs = resolve(root, rel);
    if (!existsSync(abs)) continue;
    let st;
    try {
      st = statSync(abs);
    } catch {
      continue;
    }
    if (st.isFile()) {
      out.add(rel);
    } else if (st.isDirectory()) {
      /** @param {string} absDir @param {string} relDir */
      const walk = (absDir, relDir) => {
        for (const entry of readdirSync(absDir, { withFileTypes: true })) {
          if (entry.isDirectory()) {
            if (SKIP_DIRS.has(entry.name)) continue;
            walk(join(absDir, entry.name), `${relDir}/${entry.name}`);
          } else if (entry.isFile() && TEST_FILE_RE.test(entry.name)) {
            out.add(`${relDir}/${entry.name}`);
          }
        }
      };
      walk(abs, rel);
    }
  }
  return [...out].sort();
}

/** @param {string} fromFile @param {string} spec @param {Set<string>} repoFiles */
function resolveModuleSpecifier(fromFile, spec, repoFiles) {
  let base;
  if (spec.startsWith("/")) {
    base = normalize(spec).replaceAll("\\", "/").replace(/^\//, "");
  } else if (spec.startsWith(".")) {
    base = normalize(resolve("/", dirname(fromFile), spec))
      .replaceAll("\\", "/")
      .replace(/^\//, "");
  } else {
    return null;
  }
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.cjs`,
    `${base}.json`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
    `${base}/index.js`,
    `${base}/index.mjs`,
  ];
  if (base.endsWith(".js")) {
    candidates.push(`${base.slice(0, -3)}.ts`, `${base.slice(0, -3)}.tsx`);
  }
  for (const candidate of candidates) {
    if (repoFiles.has(candidate)) return candidate;
  }
  return null;
}

const STRING_LITERAL_RE = /(["'`])((?:\\.|(?!\1)[^\\\r\n]){2,240})\1/g;
const PATH_EXTENSION_RE =
  /\.(ts|tsx|js|mjs|cjs|json|wap|wren|wrench|md|yml|yaml|html|css|wasm|c|cc|cpp|h|mm|m|rs|sh|py|plist|iso|png|svg|txt|xml|bin)$/;
// Match explicit path-consuming calls (file reads, URL resolution, subprocess spawns)
// rather than arbitrary prose/error strings.
const PATH_CALL_RE =
  /\b(?:new\s+URL|readFileSync|readFile|existsSync|readdirSync|statSync|copyFileSync|Bun\.file|Bun\.spawn|spawnSync|execFileSync|spawn|join|resolve)\s*\(([^()]{1,320})\)/g;
// Imports inside a program a test runs with `bun --eval "…"`. The transpiler
// sees that program as one string, so its imports are read from the text.
const EVAL_FLAG_RE = /["'](?:--eval|-e)["']/;
const EVAL_IMPORT_RE = /\b(?:from|import)\s*\(?\s*(["'])(\.{1,2}\/[^"'\r\n]{1,240})\1/g;
const WORKER_URL_RE = /\bnew\s+URL\s*\(\s*(["'])([^"'\r\n]{1,240})\1\s*,\s*import\.meta\.url\s*\)/g;

/** Strip JS/TS comments while preserving quoted strings so prose in comments
 *  never creates spurious dependency edges.
 * @param {string} code */
function stripComments(code) {
  return code.replace(
    /"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|`(?:\\.|[^`\\])*`|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
    (match) => (match.startsWith("//") || match.startsWith("/*") ? " " : match),
  );
}

/** Resolve a single raw path literal against `fromDir` and repo root.
 * @param {string} fromFile
 * @param {string} raw
 * @param {Set<string>} repoFiles
 * @param {Set<string>} repoDirs
 * @param {boolean} allowJsFiles
 * @param {Set<string>} files
 * @param {Set<string>} dirs */
function collectResolvedLiteral(fromFile, raw, repoFiles, repoDirs, allowJsFiles, files, dirs) {
  let cleanRaw = raw.trim();
  if (!cleanRaw || cleanRaw.includes("://") || cleanRaw.includes("*")) return;
  cleanRaw = cleanRaw.replace(/^\$\{[^}]+\}\/?/, "");
  if (!cleanRaw || cleanRaw.includes("${")) return;
  cleanRaw = cleanRaw.replace(/[?#].*$/, "");
  if (!cleanRaw.includes("/") && !PATH_EXTENSION_RE.test(cleanRaw)) return;

  const fromDir = dirname(fromFile);
  /** @type {string[]} */
  const candidates = [];
  if (cleanRaw.startsWith("/")) {
    candidates.push(normalize(cleanRaw).replaceAll("\\", "/").replace(/^\//, ""));
  } else if (cleanRaw.startsWith(".")) {
    candidates.push(
      normalize(resolve("/", fromDir, cleanRaw))
        .replaceAll("\\", "/")
        .replace(/^\//, ""),
    );
  } else {
    const repoRel = normalize(cleanRaw).replaceAll("\\", "/").replace(/^\//, "");
    candidates.push(repoRel);
    const localRel = normalize(resolve("/", fromDir, cleanRaw))
      .replaceAll("\\", "/")
      .replace(/^\//, "");
    if (localRel !== repoRel) candidates.push(localRel);
  }

  const fromIsTest = TEST_FILE_RE.test(fromFile);
  for (const candidate of candidates) {
    const clean = candidate.replace(/\/+$/, "");
    if (!clean || clean === fromFile) continue;
    // Production source never depends on test files.
    if (!fromIsTest && TEST_FILE_RE.test(clean)) continue;
    if (repoFiles.has(clean)) {
      if (allowJsFiles || !JS_FILE_RE.test(clean)) files.add(clean);
    } else if (repoDirs.has(clean) && clean.includes("/")) {
      // Require at least two path segments (e.g. `vendor/linux-wasm`,
      // `test-fixtures/wrench`) so generic top-level strings like `"apps"`
      // never create spurious broad edges.
      dirs.add(clean);
    }
  }
}

/** Extract literal relative or repo-root file/directory references from source text.
 * @param {string} fromFile
 * @param {string} code
 * @param {Set<string>} repoFiles
 * @param {Set<string>} repoDirs */
function extractLiteralReferences(fromFile, code, repoFiles, repoDirs) {
  /** @type {Set<string>} */
  const files = new Set();
  /** @type {Set<string>} */
  const dirs = new Set();
  const stripped = stripComments(code);
  const isTestOrScript = TEST_FILE_RE.test(fromFile) || fromFile.startsWith("scripts/");

  // Always capture `new URL("./worker.ts", import.meta.url)` (Workers & assets).
  for (const match of stripped.matchAll(WORKER_URL_RE)) {
    collectResolvedLiteral(fromFile, match[2], repoFiles, repoDirs, true, files, dirs);
  }

  // For tests and scripts, capture explicit file-I/O, join/resolve, and spawn targets.
  if (isTestOrScript) {
    for (const callMatch of stripped.matchAll(PATH_CALL_RE)) {
      const argText = callMatch[1];
      /** @type {string[]} */
      const parts = [];
      for (const lit of argText.matchAll(STRING_LITERAL_RE)) {
        parts.push(lit[2]);
        collectResolvedLiteral(fromFile, lit[2], repoFiles, repoDirs, true, files, dirs);
      }
      // Handle `join(ROOT, "docs", "wren")` or `join(dir, "../../linux.ts")` by
      // combining consecutive string-literal segments too.
      if (parts.length >= 2) {
        collectResolvedLiteral(fromFile, parts.join("/"), repoFiles, repoDirs, true, files, dirs);
      }
    }
    // An eval'd program resolves its imports from the directory it runs in
    // (the repo root for most, the test's own for some): follow either.
    if (EVAL_FLAG_RE.test(stripped)) {
      for (const match of stripped.matchAll(EVAL_IMPORT_RE)) {
        const target =
          resolveModuleSpecifier("package.json", match[2], repoFiles) ??
          resolveModuleSpecifier(fromFile, match[2], repoFiles);
        if (target && target !== fromFile) files.add(target);
      }
    }
    // Also capture standalone path constants referencing test-fixtures/, vendor/,
    // docs/, .github/, or local files with explicit extensions (e.g. arrays of
    // worker paths in legacy-classic-worker-syntax.test.ts).
    for (const lit of stripped.matchAll(STRING_LITERAL_RE)) {
      const raw = lit[2];
      if (
        raw.startsWith("test-fixtures/") ||
        raw.startsWith("vendor/") ||
        raw.startsWith(".github/") ||
        raw.includes("../sdk/") ||
        raw.includes("../apps/") ||
        raw.includes("../scripts/") ||
        raw.includes("../vendor/") ||
        raw.includes("../test-fixtures/") ||
        /^[a-z0-9_-]+\/[a-z0-9_.-]+\.(ts|tsx|js|mjs|cjs|wap|wren|json)$/i.test(raw)
      ) {
        collectResolvedLiteral(fromFile, raw, repoFiles, repoDirs, true, files, dirs);
      }
    }
  }
  return { files, dirs };
}

/** Owning subtree for conservative fallback on deleted or unreferenced non-JS files.
 * @param {string} file */
function owningSubtree(file) {
  const [area, second, third] = file.split("/");
  if (area === "apps" && second) return `apps/${second}/`;
  if (area === "sdk") {
    if (second && third) return `sdk/${second}/${third}/`;
    if (second) return `sdk/${second}/`;
  }
  if (area === "shell") return "shell/";
  if (area === "scripts" && second) return `scripts/${second}/`;
  return null;
}

/** Build the reverse dependency index for `requestedPaths` under `root`.
 * @param {string[]} requestedPaths
 * @param {string} [root] */
export function buildSelectionIndex(requestedPaths, root = process.cwd()) {
  const suiteTests = discoverSuiteTests(requestedPaths, root);
  const suiteTestSet = new Set(suiteTests);
  const { files: repoFiles, dirs: repoDirs } = scanRepoTree(root);

  const transpilers = {
    ts: new Bun.Transpiler({ loader: "ts" }),
    tsx: new Bun.Transpiler({ loader: "tsx" }),
    js: new Bun.Transpiler({ loader: "js" }),
  };

  /** @type {Map<string, Set<string>>} target -> Set<dependent> */
  const reverseDeps = new Map();
  /** @type {Map<string, Set<string>>} dirPrefix -> Set<dependent> */
  const dirDeps = new Map();

  /** @param {Map<string, Set<string>>} map @param {string} key @param {string} value */
  const addEdge = (map, key, value) => {
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
    }
    set.add(value);
  };

  const APP_MANIFEST_RE = /^apps\/([^/]+)\/manifest\.ts$/;
  /** App manifests hold static metadata plus a lazy `() => import("./index.ts")`
   *  thunk for `shell/app-table.ts`. Changes to `manifest.ts` itself still
   *  propagate into `shell/app-table.ts`, but internal edits to an app's
   *  implementation should not fan out through the global app registry into
   *  every unrelated desktop/Wrench test.
   * @param {string} fromFile @param {string} targetFile */
  const isLazyManifestRegistrationEdge = (fromFile, targetFile) => {
    const appId = APP_MANIFEST_RE.exec(fromFile)?.[1];
    if (!appId) return false;
    const appPrefix = `apps/${appId}/`;
    return targetFile.startsWith(appPrefix) && targetFile !== fromFile;
  };

  for (const file of repoFiles) {
    if (!JS_FILE_RE.test(file) || file.startsWith("vendor/")) continue;
    let code;
    try {
      code = readFileSync(resolve(root, file), "utf8");
    } catch {
      continue;
    }
    const scanCode = code.startsWith("#!") ? `//${code.slice(2)}` : code;
    const loader = file.endsWith(".tsx") ? "tsx" : file.endsWith(".ts") ? "ts" : "js";
    try {
      for (const imp of transpilers[loader].scanImports(scanCode)) {
        if (imp.path.startsWith(".") || imp.path.startsWith("/")) {
          const target = resolveModuleSpecifier(file, imp.path, repoFiles);
          if (target && !isLazyManifestRegistrationEdge(file, target)) {
            addEdge(reverseDeps, target, file);
          }
        }
      }
    } catch {
      // Fall back to literal reference scanning if a file fails to parse.
    }
    const refs = extractLiteralReferences(file, code, repoFiles, repoDirs);
    for (const targetFile of refs.files) {
      if (!isLazyManifestRegistrationEdge(file, targetFile)) {
        addEdge(reverseDeps, targetFile, file);
      }
    }
    for (const targetDir of refs.dirs) addEdge(dirDeps, targetDir, file);
  }

  for (const [hostImpl, seam] of PRELOAD_SEAM_EDGES) {
    if (repoFiles.has(hostImpl) && repoFiles.has(seam)) {
      addEdge(reverseDeps, hostImpl, seam);
    }
  }

  return { suiteTests, suiteTestSet, repoFiles, reverseDeps, dirDeps };
}

/** Compute the subset of `suiteTests` affected by `changedFiles` under `root`.
 * @param {string[]} requestedPaths
 * @param {string[]} changedFiles
 * @param {string} [root]
 * @param {ReturnType<typeof buildSelectionIndex>} [precomputedIndex] */
export function selectAffectedTests(
  requestedPaths,
  changedFiles,
  root = process.cwd(),
  precomputedIndex,
) {
  const normalizedChanged = [
    ...new Set(changedFiles.map(normalizeRepoPath).filter(Boolean)),
  ].sort();

  for (const file of normalizedChanged) {
    if (isFullSuiteTrigger(file)) {
      return {
        full: true,
        selected: [],
        totalTests: 0,
        reason: `global trigger changed (${file})`,
      };
    }
  }

  const { suiteTests, suiteTestSet, repoFiles, reverseDeps, dirDeps } =
    precomputedIndex ?? buildSelectionIndex(requestedPaths, root);

  /** @type {Set<string>} */
  const seeds = new Set(normalizedChanged);

  // Apply explicit repo-walking / contract rules.
  for (const file of normalizedChanged) {
    for (const rule of CONTRACT_RULES) {
      if (!rule.match(file)) continue;
      if (rule.targets) {
        for (const target of rule.targets) {
          if (repoFiles.has(target) || suiteTestSet.has(target)) seeds.add(target);
        }
      }
      if (rule.prefixes) {
        for (const prefix of rule.prefixes) {
          for (const testFile of suiteTests) {
            if (testFile.startsWith(prefix)) seeds.add(testFile);
          }
        }
      }
    }
  }

  // Apply directory-prefix literal references (e.g. vendor/linux-wasm, test-fixtures/wrench).
  for (const file of normalizedChanged) {
    for (const [dir, dependents] of dirDeps) {
      if (file === dir || file.startsWith(`${dir}/`)) {
        for (const dep of dependents) seeds.add(dep);
      }
    }
  }

  // Conservative subtree fallback for deleted files or unreferenced non-JS/TS
  // code/asset files inside apps/, sdk/, shell/, or scripts/.
  for (const file of normalizedChanged) {
    if (file.endsWith(".md")) continue;
    const exists = repoFiles.has(file);
    const hasDirectDependents = reverseDeps.has(file);
    const matchesDirDep = [...dirDeps.keys()].some(
      (dir) => file === dir || file.startsWith(`${dir}/`),
    );
    const matchesContract = CONTRACT_RULES.some(
      (rule) =>
        rule.match(file) &&
        ((rule.prefixes && rule.prefixes.length > 0) ||
          (rule.targets && !rule.targets.every((t) => t === "apps/toolbar-rule.test.ts"))),
    );
    if (!exists || (!JS_FILE_RE.test(file) && !hasDirectDependents && !matchesDirDep)) {
      const subtree = owningSubtree(file);
      if (subtree && (!exists || !matchesContract || !JS_FILE_RE.test(file))) {
        for (const testFile of suiteTests) {
          if (testFile.startsWith(subtree)) seeds.add(testFile);
        }
      }
    }
  }

  // Propagate reverse dependencies to all transitively affected tests.
  /** @type {Set<string>} */
  const visited = new Set();
  const stack = [...seeds];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || visited.has(current)) continue;
    visited.add(current);
    const parents = reverseDeps.get(current);
    if (parents) {
      for (const parent of parents) {
        if (!visited.has(parent)) stack.push(parent);
      }
    }
  }

  const selected = [...visited].filter((file) => suiteTestSet.has(file)).sort();
  if (
    suiteTests.length > 0 &&
    selected.length >= Math.ceil(suiteTests.length * FULL_SUITE_THRESHOLD)
  ) {
    return {
      full: true,
      selected: [],
      totalTests: suiteTests.length,
      reason: `${String(selected.length)}/${String(suiteTests.length)} tests affected (>= ${String(Math.round(FULL_SUITE_THRESHOLD * 100))}%)`,
    };
  }

  return {
    full: false,
    selected,
    totalTests: suiteTests.length,
    reason: `${String(selected.length)}/${String(suiteTests.length)} tests affected by ${String(normalizedChanged.length)} changed file(s)`,
  };
}

/** The PR's changed files, as ci.yml recorded them; null outside a PR.
 * @param {Record<string, string | undefined>} env
 * @returns {{ ok: true, files: string[] } | { ok: false, reason: string } | null} */
export function readChangedFilesFromEnv(env) {
  const path = env.CI_CHANGED_FILES_PATH;
  if (!path) return null;
  try {
    const parsed = changedFilesSchema.parse(JSON.parse(readFileSync(path, "utf8")));
    if (parsed.truncated) {
      return { ok: false, reason: "PR changed-files list was truncated" };
    }
    return { ok: true, files: parsed.files };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `failed to read CI_CHANGED_FILES_PATH (${detail})` };
  }
}

/** Decide whether to run the full test suite or a scoped subset.
 * @param {string[]} requestedArgs
 * @param {Record<string, string | undefined>} env
 * @param {{ root?: string }} [options]
 * @returns {{ mode: "full" | "scoped" | "legacy-migrations", flags: string[], paths: string[], reason: string, totalTests?: number }} */
export function selectTestPlan(requestedArgs, env, options = {}) {
  const flags = requestedArgs.filter((arg) => arg.startsWith("-"));
  const requestedPaths = requestedArgs.filter((arg) => !arg.startsWith("-"));
  const root = options.root ?? process.cwd();

  const isPrEvent =
    env.GITHUB_ACTIONS === "true" && env.GITHUB_EVENT_NAME === "pull_request_target";
  const forceSelection = env.CI_TEST_SELECTION_FORCE === "1";

  if (!isPrEvent && !forceSelection) {
    return {
      mode: "full",
      flags,
      paths: requestedPaths,
      reason: "non-PR run",
    };
  }

  const changedSpec = readChangedFilesFromEnv(env);
  if (changedSpec !== null) {
    if (!changedSpec.ok) {
      return {
        mode: "full",
        flags,
        paths: requestedPaths,
        reason: changedSpec.reason,
      };
    }
    const result = selectAffectedTests(requestedPaths, changedSpec.files, root);
    if (result.full) {
      return {
        mode: "full",
        flags,
        paths: requestedPaths,
        reason: result.reason,
        totalTests: result.totalTests,
      };
    }
    return {
      mode: "scoped",
      flags,
      paths: result.selected,
      reason: result.reason,
      totalTests: result.totalTests,
    };
  }

  // Legacy path while main's ci.yml still passes CI_MIGRATION_TESTS.
  if (isPrEvent && env.CI_MIGRATION_TESTS === "false") {
    return {
      mode: "legacy-migrations",
      flags,
      paths: requestedPaths.filter((path) => !migrationFixtures.has(path.replace(/^\.\//, ""))),
      reason: "legacy migration fixture filter",
    };
  }

  return {
    mode: "full",
    flags,
    paths: requestedPaths,
    reason: "full suite requested",
  };
}

/** Backwards-compatible wrapper returning the effective arguments to pass to bun test.
 * @param {string[]} paths
 * @param {Record<string, string | undefined>} env
 * @param {{ root?: string }} [options]
 * @returns {string[]} */
export function selectTestPaths(paths, env, options = {}) {
  const plan = selectTestPlan(paths, env, options);
  if (plan.mode === "scoped") {
    return [...plan.paths, ...plan.flags];
  }
  // Preserve original argument order when not expanding directories.
  const kept = new Set(plan.paths);
  return paths.filter((arg) => arg.startsWith("-") || kept.has(arg));
}
