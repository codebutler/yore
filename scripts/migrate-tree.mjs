#!/usr/bin/env bun
/** @import { TreeMap } from "./tree-map.mjs" */
// The TypeScript tree reorganization codemod (plan:
// docs/superpowers/plans/2026-09-24-ts-tree-reorg.md § 4.2), driven by the
// committed map docs/superpowers/plans/2026-09-24-ts-tree-map.json.
//
//   bun scripts/migrate-tree.mjs --area 1 --dry-run   print the moves and rewrite counts
//   bun scripts/migrate-tree.mjs --area 1             git mv + commit, then rewrite + commit
//   bun scripts/migrate-tree.mjs --check              fail on anything a completed area left stale
//   bun scripts/migrate-tree.mjs --check --unmapped   also list files the map leaves in js/
//   bun scripts/migrate-tree.mjs --new-files          move + rewrite files a rebased branch
//                                                     added under old paths
//
// Options: --root <dir> (default: the repo), --map <path>, --no-commit (leave
// the moves staged and the rewrites in the worktree — never on a shared index),
// --docs (also rewrite path mentions in CLAUDE.md, .claude/rules and docs/;
// --doc-file <path> adds a frozen file such as an active plan),
// --trailer <line> (appended to both commit messages), --verbose, --force
// (run an area out of order, or again), --allow-behind-main.
//
// An area run requires HEAD to contain origin/main: main-only files at old
// paths would otherwise miss the move and break when main merges. Running an
// area marks it `"applied": true` in the map; --check then fails on any file
// still at an old path of an applied area, any specifier/path/Wren import
// that still names a moved path, and any specifier into a moved-away path
// whose file exists at neither end. --new-files moves and rewrites them.
//
// Everything is planned against the PRE-move tree, before anything moves:
//
//   1. moves    — the area's entries expanded to files (a file entry carries
//                 its co-located tests; see scripts/tree-map.mjs).
//   2. rewrites — every relative (or root-absolute) module specifier in
//                 .ts/.tsx/.js/.mjs under js/ sdk/ shell/ apps/ scripts/, the
//                 root boot.js/sw.js/vite.config.mts and vendor/*/pc-*.js:
//                 `import`/`export … from`, `import type`, `import("…")`,
//                 type-position `import("…")`, JSDoc `import("…")`, and
//                 `new URL("…", import.meta.url)`. Each is resolved against
//                 the pre-move tree, mapped, and re-relativized from the
//                 importer's post-move location, keeping the form it was
//                 written in (extension, `.js` for a `.ts`, directory).
//              — path mentions outside the module graph: `js/…`/`sdk/…`
//                 (optionally `/` or `./` prefixed) naming a moved file, or a
//                 path under a directory that moved whole, in code (comments
//                 and strings alike — e2e's `/js/…` URLs, the check scripts'
//                 literals), tsconfigs, package.json, dev-server.py, the
//                 workflows and index.html.
//              — Wren `import "<module>"` strings, where a moved file is a
//                 generated Wren module: its module is named after its path
//                 (js/wren/gen/module-path.ts), so `js/time.ts` → `sdk/std/time.ts`
//                 turns `import "time"` into `import "std/time"` everywhere a
//                 Wren program is written down (samples, docs, tests, JSDoc).
//   3. `git mv` + commit ("chore(tree): move …") in ONE step — Paseo worktrees
//      share the index with Eric's terminal, and a staged rename left between
//      steps is swept into his next commit (plan § 4.3).
//   4. write the rewrites, regenerate the Wren bindings when a Wren module
//      moved, oxfmt the edited files, commit ("chore(tree): rewrite imports …").
//
// Template-literal specifiers with substitutions and `new URL(<name>, …)` are
// not rewritten; the dry run lists the ones in moved files for a human.

import ts from "typescript-api";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, posix, resolve } from "node:path";
import {
  DEFAULT_MAP,
  TEST_FILE,
  createPathMapper,
  followTest,
  loadTreeMap,
  testOwner,
  wrenModulePath,
} from "./tree-map.mjs";

/** The importing file's own directory, as a join's first argument. */
const HERE =
  /^(import\.meta\.dir(name)?|__dirname|(path\.|posix\.)?dirname\((fileURLToPath\()?import\.meta\.url\)?\))$/;
/** A call whose literal arguments are path segments. */
const JOIN_CALLEE = /^(path\.|posix\.)?(join|resolve)$/;
const CODE = /\.(ts|tsx|js|mjs|cjs|mts)$/;
const CODE_ROOTS = ["js/", "sdk/", "shell/", "apps/", "scripts/"];
const ROOT_CODE = new Set(["boot.js", "sw.js", "vite.config.mts"]);
/** Path-bearing files outside the module graph (mentions only). */
const CONFIG_TEXT = /** @param {string} f */ (/** @type {string} */ f) =>
  /^(tsconfig[^/]*\.json|jsconfig\.json|package\.json|dev-server\.py|index\.html)$/.test(f) ||
  // HTML test fixtures import modules from inline scripts.
  (f.endsWith(".html") && CODE_ROOTS.some((r) => f.startsWith(r))) ||
  /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f);
/** Prose rewritten only with --docs (plan § 4.5, area 8). */
const DOC_TEXT = /** @param {string} f */ (/** @type {string} */ f) =>
  /^(CLAUDE|AGENTS|README)\.md$/.test(f) ||
  /^\.claude\/rules\/.*\.md$/.test(f) ||
  (/^docs\/.*\.md$/.test(f) && !f.startsWith("docs/superpowers/plans/")) ||
  (f.endsWith(".md") && CODE_ROOTS.some((r) => f.startsWith(r)));
/** Where Wren programs and their tests live: residual module names are noted. */
const WREN_PLACE = /(^|\/)(wren|wrench[\w-]*|scribe)\/|^docs\/wren\//;
/** Files that carry Wren programs. */
const WREN_TEXT = /\.(wren|wrench|md|ts|tsx|js|mjs|ya?ml|json|html)$/;
/** Never rewritten except for module specifiers: the history (blog, plans),
 *  third-party code, generated output (regenerated instead), this codemod and
 *  its map, and the files that state the path→module rule by example. */
const FROZEN = /** @param {string} f */ (/** @type {string} */ f) =>
  f.startsWith("blog/") ||
  f.startsWith("docs/superpowers/plans/") ||
  f.startsWith("vendor/") ||
  f.startsWith("node_modules/") ||
  /(^|\/)wren\/generated\//.test(f) ||
  f === "docs/wren/SIGNATURES.md" ||
  /^scripts\/(migrate-tree|tree-map)[.\w-]*$/.test(f) ||
  f.startsWith("scripts/fixtures/migrate-tree/") ||
  /(^|\/)wren\/gen\/(module-path\.ts|gen\.test\.ts)$/.test(f);

/**
 * @typedef {{ moves: Map<string, string>, errors: string[], warnings: string[], applied: string[], review?: string[] }} MovePlan
 * @typedef {{ ok: boolean, errors: string[], plan: MovePlan, rewrites?: ReturnType<typeof planRewrites> }} MigrationResult
 * @typedef {ReturnType<typeof makeTree>} SourceTree
 * @typedef {{ root?: string, map?: TreeMap, mapPath?: string, areas?: string[],
 * newFiles?: boolean, force?: boolean, check?: boolean, dryRun?: boolean,
 * allowBehindMain?: boolean, docs?: boolean, docFiles?: string[], verbose?: boolean,
 * commit?: boolean, trailer?: string, log?: (message: string) => void }} MigrationOptions
 * @typedef {{ wren?: Map<string, string>, wrenNotes?: string[], check?: boolean,
 * entries?: [string, string][], docs?: boolean, docFiles?: string[], countDocs?: boolean }} RewriteOptions
 */

// ─── the tree ────────────────────────────────────────────────────────────────

/** Tracked files (git) or, outside a repo, every file under root. */
/** @param {string} root @returns {string[]} */
export function listFiles(root) {
  try {
    const out = execFileSync("git", ["ls-files", "-z"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 1 << 28,
    });
    return out
      .split("\0")
      .filter(Boolean)
      .filter((f) => existsSync(join(root, f)));
  } catch {
    /** @type {string[]} */
    const out = [];
    const walk = (/** @type {string} */ rel) => {
      for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
        const p = rel ? `${rel}/${e.name}` : e.name;
        if (e.name === ".git" || e.name === "node_modules") continue;
        if (e.isDirectory()) walk(p);
        else out.push(p);
      }
    };
    walk("");
    return out;
  }
}

/** @param {string} root @param {string[]} files */
export function makeTree(root, files) {
  const set = new Set(files);
  /** @type {Set<string>} */
  const dirs = new Set();
  for (const f of files)
    for (let d = posix.dirname(f); d !== "."; d = posix.dirname(d)) dirs.add(d);
  const onDisk = (/** @type {string} */ p, /** @type {boolean} */ dir) => {
    try {
      const s = statSync(join(root, p));
      return dir ? s.isDirectory() : s.isFile();
    } catch {
      return false;
    }
  };
  return {
    files,
    isFile: (/** @type {string} */ p) => set.has(p) || onDisk(p, false),
    isDir: (/** @type {string} */ p) => dirs.has(p) || onDisk(p, true),
  };
}

// ─── 1. moves ────────────────────────────────────────────────────────────────

/**
 * Expand the chosen areas' entries to file moves against `files`.
 * @param {TreeMap} map
 * @param {string[]} files
 * @param {{ areas?: string[], newFiles?: boolean, isFile: (p: string) => boolean, isDir: (p: string) => boolean, force?: boolean }} opts
 * @returns {MovePlan}
 */
export function planMoves(map, files, opts) {
  /** @type {Map<string, string>} */
  const moves = new Map();
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const warnings = [];
  /** @type {string[]} */
  const applied = [];
  const mapper = createPathMapper(map);
  const fileSet = new Set(files);
  /** @type {Map<string, string[]>} */
  const siblings = new Map();
  for (const f of files) {
    const d = posix.dirname(f);
    const names = siblings.get(d) ?? [];
    names.push(posix.basename(f));
    siblings.set(d, names);
  }
  const under = (/** @type {string} */ dir) =>
    files.filter(/** @param {string} f */ (f) => f.startsWith(dir));

  /** Areas the codemod has run (marked `"applied": true` in the map). */
  const done = new Set(map.areas.filter((a) => a.applied).map((a) => a.id));
  if (opts.newFiles) {
    // A branch's files still under an old path of an applied area: added
    // there after the area ran, or merged in from a branch (main) that never
    // saw the move.
    for (const f of files) {
      const hit = mapper.stepEntry(f);
      if (!hit || !done.has(hit.area)) continue;
      if (hit.kind === "file" && opts.isFile(hit.to)) errors.push(`${f} and ${hit.to} both exist`);
      else moves.set(f, hit.to);
    }
  } else {
    const chosen = new Set(opts.areas);
    const order = map.areas.map((a) => a.id);
    for (const id of chosen)
      if (!order.includes(id)) errors.push(`no area "${id}" (areas: ${order.join(", ")})`);
    const last = Math.max(...[...chosen].map((id) => order.indexOf(id)));
    for (const area of map.areas) {
      const idx = order.indexOf(area.id);
      const run = chosen.has(area.id);
      const fileEntries = Object.entries(area.moves).filter(([k]) => !k.endsWith("/"));
      const dirEntries = Object.entries(area.moves)
        .filter(([k]) => k.endsWith("/"))
        .sort((a, b) => b[0].length - a[0].length);
      if (!run) {
        // Areas run in order: an earlier area's directory entries would
        // otherwise be swept by a later, shorter one.
        if (idx < last && !opts.force && !area.applied)
          errors.push(`area ${area.id} is not applied yet; run it first or pass --force`);
        continue;
      }
      if (area.applied && !opts.force)
        errors.push(
          `area ${area.id} is already applied; use --new-files for files that arrived since`,
        );
      /** @type {Map<string, string>} */
      const explicit = new Map();
      for (const [from, to] of fileEntries) {
        if (fileSet.has(from)) {
          moves.set(from, to);
          explicit.set(from, to);
        } else if (opts.isFile(to)) applied.push(from);
        else
          warnings.push(
            `area ${area.id}: ${from} does not exist (seam not landed, or the map is stale)`,
          );
      }
      // Tests travel with an explicit sibling, even inside a moving directory.
      for (const f of files) {
        if (moves.has(f) || !TEST_FILE.test(f)) continue;
        const d = posix.dirname(f);
        const owner = testOwner(posix.basename(f), siblings.get(d) ?? []);
        const ownerPath = owner && (d === "." ? owner : `${d}/${owner}`);
        if (!owner || !ownerPath) continue;
        const destination = explicit.get(ownerPath);
        if (destination === undefined) continue;
        const deeper = dirEntries.find(([k]) => f.startsWith(k) && k.length > d.length + 1);
        if (!deeper) moves.set(f, followTest(posix.basename(f), owner, destination));
      }
      for (const [from, to] of dirEntries) {
        const hits = under(from).filter((f) => !moves.has(f));
        for (const f of hits) moves.set(f, to + f.slice(from.length));
        if (!hits.length) {
          if (opts.isDir(to.slice(0, -1))) applied.push(from);
          else
            warnings.push(
              `area ${area.id}: ${from} holds no files (seam not landed, or the map is stale)`,
            );
        }
      }
    }
  }

  // Validate: one source per target, no target already occupied.
  /** @type {Map<string, string>} */
  const targets = new Map();
  for (const [from, to] of moves) {
    if (targets.has(to)) errors.push(`${from} and ${String(targets.get(to))} both move to ${to}`);
    targets.set(to, from);
    if ((fileSet.has(to) || opts.isFile(to)) && !moves.has(to))
      errors.push(`${from} → ${to}: the target exists`);
    if (from === to) moves.delete(from);
  }
  const review = opts.newFiles
    ? []
    : map.areas.filter((a) => opts.areas?.includes(a.id)).flatMap((a) => a.review ?? []);
  return { moves, errors, warnings, applied, review };
}

// ─── 2. rewrites ─────────────────────────────────────────────────────────────

/** Every module-specifier site in one file: offsets of the literal's text. */
/** @param {string} fileName @param {string} text */
export function specifierSites(fileName, text) {
  const kind = fileName.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : /\.(js|mjs|cjs)$/.test(fileName)
      ? ts.ScriptKind.JS
      : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
  /** @type {{start: number, end: number, spec: string, kind: string, line: number, typeOnly: boolean}[]} */
  const sites = [];
  /** @type {{line: number, text: string}[]} */
  const dynamic = [];
  /** @type {{start: number, end: number, segs: string[], quote: string, fromHere: boolean}[]} */
  const joins = [];
  const lit = (
    /** @type {ts.Node | undefined} */ n,
    /** @type {string} */ k,
    /** @type {boolean} */ typeOnly = false,
  ) => {
    if (n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)))
      sites.push({
        start: n.getStart(sf) + 1,
        end: n.getEnd() - 1,
        spec: n.text,
        kind: k,
        typeOnly,
        line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1,
      });
    else if (
      n &&
      ts.isTemplateExpression(n) &&
      /^\.{1,2}\/(.*\/)?/.test(n.head.text) &&
      n.head.rawText === n.head.text
    ) {
      // `../../vendor/pico/${name}`: the static directory prefix is a path.
      const dir = n.head.text.slice(0, n.head.text.lastIndexOf("/") + 1);
      const start = n.head.getStart(sf) + 1;
      sites.push({
        start,
        end: start + dir.length,
        spec: dir,
        kind: "template",
        typeOnly: false,
        line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1,
      });
    } else if (n) {
      const head = ts.isTemplateExpression(n) ? n.head.text : ts.isIdentifier(n) ? n.text : null;
      if (head !== null)
        dynamic.push({
          line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1,
          text: n.getText(sf),
        });
    }
  };
  const isImportMetaUrl = (/** @type {ts.Node | undefined} */ n) =>
    !!n &&
    ts.isPropertyAccessExpression(n) &&
    n.name.text === "url" &&
    ts.isMetaProperty(n.expression) &&
    n.expression.keywordToken === ts.SyntaxKind.ImportKeyword;
  const visit = (/** @type {ts.Node} */ n) => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier)
      lit(
        n.moduleSpecifier,
        "import",
        ts.isImportDeclaration(n)
          ? n.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword
          : n.isTypeOnly,
      );
    else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference))
      lit(n.moduleReference.expression, "import");
    else if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword)
      lit(n.arguments[0], "dynamic");
    else if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument))
      lit(n.argument.literal, "type", true);
    else if (
      ts.isNewExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === "URL" &&
      n.arguments?.length === 2 &&
      isImportMetaUrl(n.arguments[1])
    )
      lit(n.arguments[0], "url");
    else if (ts.isCallExpression(n) && JOIN_CALLEE.test(n.expression.getText(sf))) {
      // path.join(root, "js", "apps", dir): a run of literal segments is a path.
      // join(import.meta.dir, "../..") — a run right after the file's own
      // directory is a path relative to the file.
      /** @type {ts.StringLiteral[]} */
      let run = [];
      let fromHere = false;
      const flush = () => {
        const last = run.at(-1);
        if (last)
          joins.push({
            start: run[0].getStart(sf),
            end: last.getEnd(),
            segs: run.map((a) => a.text),
            quote: run[0].getText(sf)[0],
            fromHere,
          });
        run = [];
      };
      n.arguments.forEach((a, i) => {
        if (ts.isStringLiteral(a)) run.push(a);
        else {
          flush();
          fromHere = i === 0 && HERE.test(a.getText(sf));
        }
      });
      flush();
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  // Relative path strings that are not specifiers: a list of files a test
  // reads with `new URL(name, import.meta.url)`. Rewritten only when they
  // name an existing file exactly (planRewrites checks the form).
  const specStarts = new Set(sites.map((x) => x.start));
  const strings = (/** @type {ts.Node} */ n) => {
    if (
      (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) &&
      /^\.{1,2}\/[^\s"'`]+$/.test(n.text) &&
      !specStarts.has(n.getStart(sf) + 1)
    )
      sites.push({
        start: n.getStart(sf) + 1,
        end: n.getEnd() - 1,
        spec: n.text,
        kind: "string",
        typeOnly: false,
        line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1,
      });
    ts.forEachChild(n, strings);
  };
  strings(sf);
  if (kind === ts.ScriptKind.JS) {
    // JSDoc `import("./x.ts").T` lives in comments the AST walk skips.
    const seen = new Set(sites.map((s) => s.start));
    for (const m of text.matchAll(/import\(\s*(["'])([^"'\n]+)\1\s*\)/g)) {
      const start = m.index + m[0].indexOf(m[1]) + 1;
      if (!seen.has(start))
        sites.push({
          start,
          end: start + m[2].length,
          spec: m[2],
          kind: "jsdoc",
          typeOnly: true,
          line: text.slice(0, start).split("\n").length,
        });
    }
  }
  return { sites, dynamic, joins };
}

const EXT = /\.(ts|tsx|js|jsx|mjs|cjs|mts)$/;

/**
 * Resolve a specifier against the pre-move tree. Returns the target and the
 * form it was written in, or `stale` (the target is gone, but the map sends it
 * to a file that exists: an area already moved it).
 */
/** @param {ReturnType<typeof makeTree>} tree @param {ReturnType<typeof createPathMapper>} mapper @param {string} from @param {string} spec
 * @returns {null | {unresolved: true, candidates: string[]} | ({unresolved?: false, target: string, form: string, suffix: string, absolute: boolean} & ({stale: false} | {stale: true, now: string}))} */
export function resolveSpecifier(tree, mapper, from, spec) {
  const parts = /^([^?#]*)(.*)$/.exec(spec);
  if (!parts) throw new Error(`Invalid module specifier: ${spec}`);
  const [path, suffix = ""] = parts.slice(1);
  let base;
  if (path.startsWith("./") || path.startsWith("../") || path === "." || path === "..")
    base = posix.normalize(posix.join(posix.dirname(from), path));
  else if (path.startsWith("/") && !path.startsWith("//")) base = posix.normalize(path.slice(1));
  else return null;
  if (base.startsWith("../")) return null;
  const candidates = [];
  if (path.endsWith("/") || path === "." || path === "..")
    candidates.push([base.replace(/\/$/, ""), "dir"]);
  else {
    candidates.push([base, "file"]);
    if (!EXT.test(base))
      for (const e of [".ts", ".tsx", ".js", ".mjs"]) candidates.push([base + e, "addExt"]);
    if (/\.jsx?$/.test(base))
      for (const e of [".ts", ".tsx"]) candidates.push([base.replace(/\.jsx?$/, e), "jsToTs"]);
    for (const e of ["ts", "tsx", "js", "mjs"]) candidates.push([`${base}/index.${e}`, "index"]);
    candidates.push([base, "dir"]);
  }
  for (const [c, form] of candidates)
    if (form === "dir" ? tree.isDir(c) : tree.isFile(c))
      return { target: c, form, suffix, stale: false, absolute: path.startsWith("/") };
  for (const [c, form] of candidates) {
    if (form === "dir") continue;
    const t = mapper.final(c);
    if (t !== c && tree.isFile(t))
      return { target: c, form, suffix, stale: true, now: t, absolute: path.startsWith("/") };
  }
  return { unresolved: true, candidates: candidates.map(([c]) => c) };
}

/**
 * Wren module renames: a moved file whose old path names a generated Wren
 * module (listed by <x>/wren/generated/index.ts) gets the module named after
 * its new path. With `check`, every map key that is gone counts as moved.
 */
/** @param {string} root @param {SourceTree} tree @param {TreeMap} map @param {Map<string, string>} moves @param {boolean} check */
export function wrenRenames(root, tree, map, moves, check = false) {
  const mapper = createPathMapper(map);
  /** @type {Set<string>} */
  const modules = new Set();
  /** @type {string[]} */
  const notes = [];
  const genIndexes = tree.files.filter((f) => /(^|\/)wren\/generated\/index\.ts$/.test(f));
  for (const f of genIndexes)
    for (const m of readFileSync(join(root, f), "utf8").matchAll(/from "\.\/(.+)\/index\.ts"/g))
      modules.add(m[1]);
  /** @type {Map<string, string>} */
  const renames = new Map();
  const sources = check
    ? map.areas
        .flatMap((a) => Object.keys(a.moves))
        .filter((k) => /\.tsx?$/.test(k) && !tree.isFile(k))
    : [...moves.keys()].filter((k) => /\.tsx?$/.test(k));
  for (const from of sources) {
    const to = check ? mapper.final(from) : moves.get(from);
    if (to === undefined || !/\.tsx?$/.test(to)) continue;
    const a = wrenModulePath(from);
    const b = wrenModulePath(to);
    if (a === b || !(modules.has(a) || (check && modules.has(b)))) continue;
    // The generator never reads internal/: a module moving there stops being
    // generated. Its classes need a re-export from the area's public file
    // first; renaming `import "a"` to an internal path would name nothing.
    if (b.split("/").includes("internal")) {
      notes.push(
        `Wren module "${a}" (${from}) moves under internal/ and will stop being generated: re-export its classes from the area's public file, then rewrite \`import "${a}"\` by hand`,
      );
      continue;
    }
    renames.set(a, b);
  }
  return { renames, modules, notes, genRoots: genIndexes.map((f) => posix.dirname(f)) };
}

/** The committed generated files of renamed modules move with them, so code
 *  that imports a generated descriptor keeps resolving until regeneration. */
/** @param {SourceTree} tree @param {ReturnType<typeof wrenRenames>} options */
export function generatedMoves(tree, { renames, modules, genRoots }) {
  /** @type {Map<string, string>} */
  const out = new Map();
  if (!renames.size) return out;
  const byLength = [...modules].sort((a, b) => b.length - a.length);
  for (const g of genRoots)
    for (const f of tree.files) {
      if (!f.startsWith(`${g}/`)) continue;
      const rel = f.slice(g.length + 1);
      const mod = byLength.find((m) => rel.startsWith(`${m}/`));
      const renamed = mod ? renames.get(mod) : undefined;
      if (mod && renamed !== undefined) out.set(f, `${g}/${renamed}${rel.slice(mod.length)}`);
    }
  return out;
}

/** Is `path` claimed by an entry of an area that has already run? */
/** @param {TreeMap} map @param {ReturnType<typeof createPathMapper>} mapper @param {string} path */
export function movedAway(map, mapper, path) {
  const hit = mapper.stepEntry(path);
  return !!hit && map.areas.some((a) => a.id === hit.area && a.applied);
}

/**
 * Directories that move whole: every file under `d` goes to `D` + its
 * sub-path. Only those may have their bare name or a glob rewritten.
 */
/** @param {Map<string, string>} moves @param {string[]} files */
function wholeDirs(moves, files) {
  /** @type {Map<string, string | null>} */
  const cand = new Map();
  for (const [from, to] of moves)
    for (let d = posix.dirname(from); d !== "."; d = posix.dirname(d)) {
      const rest = from.slice(d.length);
      const D = to.endsWith(rest) ? to.slice(0, -rest.length) : null;
      if (!cand.has(d)) cand.set(d, D);
      else if (cand.get(d) !== D) cand.set(d, null);
    }
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const [d, D] of cand) {
    if (!D || D === d) continue;
    const inside = files.filter(/** @param {string} f */ (f) => f.startsWith(`${d}/`));
    if (inside.every((f) => moves.get(f) === D + f.slice(d.length))) out.set(d, D);
  }
  return out;
}

/** @param {string} fromNew @param {string} targetNew @param {string} form @param {string} orig @param {boolean} absolute */
function render(fromNew, targetNew, form, orig, absolute) {
  let rel = absolute ? `/${targetNew}` : posix.relative(posix.dirname(fromNew), targetNew) || ".";
  if (!absolute && !rel.startsWith(".")) rel = `./${rel}`;
  const origPath = orig.replace(/[?#].*$/, "");
  switch (form) {
    case "file":
      return rel;
    case "addExt":
      return rel.replace(EXT, "");
    case "jsToTs":
      return rel.replace(/\.tsx$/, ".jsx").replace(/\.ts$/, ".js");
    case "index": {
      if (!/^index\.[a-z]+$/.test(posix.basename(targetNew))) return rel.replace(EXT, "");
      let dir = absolute
        ? `/${posix.dirname(targetNew)}`
        : posix.relative(posix.dirname(fromNew), posix.dirname(targetNew)) || ".";
      if (!absolute && !dir.startsWith(".")) dir = `./${dir}`;
      return dir + (origPath.endsWith("/") ? "/" : "");
    }
    case "dir":
      return rel + (origPath.endsWith("/") && !rel.endsWith("/") ? "/" : "");
  }
  return rel;
}

/**
 * Plan every text edit. `moves` is this run's old→new; the tree is pre-move.
 * @returns {{ edits: Map<string, {to: string, text: string}>, counts: Record<string, number>, notes: string[] }}
 */
/** @param {string} root @param {SourceTree} tree @param {TreeMap} map @param {Map<string, string>} moves @param {RewriteOptions} opts */
export function planRewrites(root, tree, map, moves, opts = {}) {
  const mapper = createPathMapper(map);
  /** @type {Record<string, number>} */
  const counts = {
    template: 0,
    string: 0,
    import: 0,
    dynamic: 0,
    type: 0,
    jsdoc: 0,
    url: 0,
    stale: 0,
    mention: 0,
    wren: 0,
    docMention: 0,
  };
  /** @type {string[]} */
  const notes = [];
  /** --check: specifiers into moved-away paths nothing can fix. */
  /** @type {string[]} */
  const leftovers = [];
  /** @type {Map<string, {to: string, text: string, kinds: Set<string>}>} */
  const edits = new Map();
  const dirs = wholeDirs(moves, tree.files);
  const oldRoots = new Set(
    map.areas.flatMap((a) => Object.keys(a.moves).map((k) => k.slice(0, k.indexOf("/")))),
  );

  const wren = opts.wren ?? wrenRenames(root, tree, map, moves, opts.check).renames;
  if (opts.wrenNotes) notes.push(...opts.wrenNotes);

  const mentionTarget = /** @param {string} p */ (/** @type {string} */ p) => {
    const direct = moves.get(p);
    if (direct) return direct;
    const js = p.endsWith(".js") ? moves.get(p.replace(/\.js$/, ".ts")) : undefined;
    if (js) return js.replace(/\.ts$/, ".js");
    for (let d = p.replace(/\/$/, ""); d !== "."; d = posix.dirname(d)) {
      const to = dirs.get(d);
      if (to) return to + p.slice(d.length);
    }
    if (!tree.isFile(p) && !tree.isDir(p.replace(/\/$/, ""))) {
      const t = mapper.final(p);
      if (t !== p && (tree.isFile(t) || tree.isDir(t.replace(/\/$/, "")))) return t;
      // A prose mention of a module by its old .js name (it became .ts).
      if (p.endsWith(".js")) {
        const ts = mapper.final(p.replace(/\.js$/, ".ts"));
        if (ts !== p.replace(/\.js$/, ".ts") && tree.isFile(ts)) return ts;
      }
    }
    // A directory that split (js/kernel/wasi/: futex.ts goes one way, the
    // rest another) follows its directory entry, as --check reads it later.
    const d = p.replace(/\/$/, "");
    if (
      tree.isDir(d) &&
      tree.files.some(/** @param {string} f */ (f) => f.startsWith(`${d}/`) && moves.has(f))
    ) {
      const hit = mapper.stepEntry(`${d}/`);
      const dest = hit?.kind === "dir" ? hit.to.replace(/\/$/, "") : null;
      if (
        dest &&
        [...moves.values()].some(/** @param {string} f */ (f) => f.startsWith(`${dest}/`))
      )
        return dest + p.slice(d.length);
    }
    return null;
  };
  const rootAlt = [...oldRoots]
    .map(/** @param {string} r */ (r) => r.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  const MENTION = new RegExp(
    `(?<![\\w.\\/@-])(\\.\\/|\\/)?((?:${rootAlt})\\/[\\w.\\/*-]*[\\w*])`,
    "g",
  );

  for (const file of tree.files) {
    const isCode =
      CODE.test(file) &&
      (CODE_ROOTS.some((r) => file.startsWith(r)) ||
        ROOT_CODE.has(file) ||
        /^vendor\/[^/]+\/pc-[^/]+\.js$/.test(file));
    const isConfig = CONFIG_TEXT(file);
    const forced = !!opts.docFiles?.includes(file);
    const isDoc = (DOC_TEXT(file) || forced) && !isCode;
    const frozen = FROZEN(file) && !forced;
    const wantsWren = wren.size > 0 && WREN_TEXT.test(file) && !frozen;
    if (!isCode && !isConfig && !(isDoc && (opts.docs || opts.countDocs)) && !wantsWren) continue;
    if (frozen && !isCode) continue;
    const text = readFileSync(join(root, file), "utf8");
    const fileNew = moves.get(file) ?? file;
    /** @type {{start: number, end: number, value: string, kind: string}[]} */
    const out = [];
    /** @type {[number, number][]} */
    const taken = [];

    if (isCode) {
      let parsed;
      try {
        parsed = specifierSites(file, text);
      } catch (e) {
        notes.push(`${file}: could not parse (${e instanceof Error ? e.message : String(e)})`);
        parsed = { sites: [], dynamic: [], joins: [] };
      }
      for (const s of parsed.sites) {
        if (s.kind !== "string") taken.push([s.start, s.end]);
        const r = resolveSpecifier(tree, mapper, file, s.spec);
        if (!r) continue;
        // A plain string counts only when it names a file exactly.
        if (s.kind === "string" && (r.unresolved || r.form !== "file")) continue;
        if (s.kind === "string") taken.push([s.start, s.end]);
        // A template's directory prefix counts only when it names a directory.
        if (s.kind === "template" && (r.unresolved || r.form !== "dir")) {
          if (moves.has(file))
            notes.push(
              `${file}:${String(s.line)}: computed specifier \`${s.spec}…\` — check by hand`,
            );
          continue;
        }
        if (r.unresolved) {
          if (moves.has(file) && !s.spec.startsWith("/"))
            notes.push(`${file}: unresolved specifier ${s.spec}`);
          // A path an applied area moved away, whose file never came with it
          // (a branch that had not merged the file when the area ran).
          if (opts.check && r.candidates.some((c) => movedAway(map, mapper, c)))
            leftovers.push(
              `${file}:${String(s.line)}: ${s.spec} names a path an applied area moved (the file is missing at both ends)`,
            );
          continue;
        }
        let targetNew;
        if (r.stale) targetNew = r.now;
        else if (r.form === "dir") {
          const to = dirs.get(r.target);
          targetNew = to ?? r.target;
          if (
            !to &&
            tree.files.some(
              /** @param {string} f */ (f) => f.startsWith(`${r.target}/`) && moves.has(f),
            )
          )
            notes.push(`${file}: ${s.spec} names a directory that did not move whole`);
        } else targetNew = moves.get(r.target) ?? r.target;
        if (!r.stale && fileNew === file && targetNew === r.target) continue;
        const value = render(fileNew, targetNew, r.form, s.spec, r.absolute) + r.suffix;
        if (value !== s.spec) {
          out.push({ start: s.start, end: s.end, value, kind: r.stale ? "stale" : s.kind });
        }
      }
      for (const j of parsed.joins) {
        if (j.fromHere) {
          // Re-relativize from the file's new directory, when it names
          // something that exists (the repo root, a vendored file). A lone
          // literal naming a file was already handled as a path string.
          if (taken.some(([x, y]) => j.start < y && j.end > x)) continue;
          const rel = j.segs.join("/");
          const base = posix.normalize(posix.join(posix.dirname(file), rel));
          if (base.startsWith("../")) continue;
          const isDir = base === "." || tree.isDir(base);
          if (!isDir && !tree.isFile(base)) continue;
          const target = isDir ? (dirs.get(base) ?? base) : (moves.get(base) ?? base);
          const fileNew = moves.get(file) ?? file;
          const next = posix.relative(posix.dirname(fileNew), target) || ".";
          if (next === posix.normalize(rel)) continue;
          const value =
            j.segs.length === 1
              ? j.quote + next + j.quote
              : next
                  .split("/")
                  .map((seg) => j.quote + seg + j.quote)
                  .join(", ");
          out.push({ start: j.start, end: j.end, value, kind: "string" });
          taken.push([j.start, j.end]);
          continue;
        }
        const joined = posix.normalize(j.segs.join("/")).replace(/\/$/, "");
        if (!oldRoots.has(joined.split("/")[0])) continue;
        const to = mentionTarget(joined);
        if (!to || to === joined) continue;
        out.push({
          start: j.start,
          end: j.end,
          value: to
            .split("/")
            .map((seg) => j.quote + seg + j.quote)
            .join(", "),
          kind: "mention",
        });
        taken.push([j.start, j.end]);
      }
      if (moves.has(file))
        for (const d of parsed.dynamic)
          notes.push(`${file}:${String(d.line)}: computed specifier ${d.text} — check by hand`);
    }

    if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(file) && opts.entries?.length) {
      // A path-filter list entry `- 'X/**'` for a directory that split: one
      // entry per destination the run's map entries name (plus X itself if
      // anything stays), so the filter still covers every moved file.
      for (const m of text.matchAll(/^([ \t]*-[ \t]+)(['"]?)([\w./-]+)\/\*\*\2[ \t]*$/gm)) {
        const dir = m[3];
        if (
          dirs.has(dir) ||
          !tree.files.some(
            /** @param {string} f */ (f) => f.startsWith(`${String(dir)}/`) && moves.has(f),
          )
        )
          continue;
        /** @type {Set<string>} */
        const targets = new Set();
        for (const [from, to] of opts.entries)
          if (from.startsWith(`${String(dir)}/`)) targets.add(from.endsWith("/") ? `${to}**` : to);
        if (
          tree.files.some(
            /** @param {string} f */ (f) => f.startsWith(`${String(dir)}/`) && !moves.has(f),
          )
        )
          targets.add(`${String(dir)}/**`);
        const start = m.index;
        const end = start + m[0].length;
        if (taken.some(([a, b]) => start < b && end > a)) continue;
        const value = [...targets]
          .map((t) => `${String(m[1])}${String(m[2])}${t}${String(m[2])}`)
          .join("\n");
        out.push({ start, end, value, kind: "mention" });
        taken.push([start, end]);
      }
    }

    if ((isCode || isConfig || (isDoc && (opts.docs || opts.countDocs))) && !frozen) {
      for (const m of text.matchAll(MENTION)) {
        const start = m.index + (m.at(1)?.length ?? 0);
        const end = start + m[2].length;
        if (taken.some(([a, b]) => start < b && end > a)) continue;
        const to = mentionTarget(m[2]);
        if (!to || to === m[2]) continue;
        const kind = isDoc ? "docMention" : "mention";
        if (isDoc && !opts.docs) {
          counts.docMention++;
          continue;
        }
        out.push({ start, end, value: to, kind });
        taken.push([start, end]);
      }
    }

    if (wantsWren) {
      // `import "time" for …`, `Runtime.hasModule("time")`, `in module "time"`.
      // A keyword may follow a JS escape inside a string ("…\nimport \"vfs\"").
      const WREN_MODULE =
        /((?:\b|(?<=\\[nt]))(?:import\s+|hasModule\(\s*|module\s+))(\\?["'])([A-Za-z0-9_/-]+)(\\?["'])/g;
      for (const m of text.matchAll(WREN_MODULE)) {
        const replacement = wren.get(m[3]);
        if (m[2] !== m[4] || replacement === undefined) continue;
        const start = m.index + m[1].length + m[2].length;
        const end = start + m[3].length;
        if (taken.some(([a, b]) => start < b && end > a)) continue;
        out.push({ start, end, value: replacement, kind: "wren" });
        taken.push([start, end]);
      }
      // Anything else that quotes a renamed module is for a human: a frame
      // label ("time sleep(_)"), a module list's contains("time").
      if (WREN_PLACE.test(file) || out.some((e) => e.kind === "wren"))
        for (const [a] of wren)
          for (const m of text.matchAll(
            new RegExp(
              `((?:contains\\(\\s*)?\\\\?["'])${a.replace(/[/-]/g, "\\$&")}(?= \\w+\\(|\\\\?["']\\))`,
              "g",
            ),
          )) {
            const start = m.index + m[1].length;
            if (
              !m[1].startsWith("contains") &&
              !/ \w+\(/.test(text.slice(start + a.length, start + a.length + 40))
            )
              continue;
            if (taken.some(([x, y]) => start < y && start + a.length > x)) continue;
            const line = text.slice(0, m.index).split("\n").length;
            notes.push(
              `${file}:${String(line)}: quotes Wren module "${a}" outside an import — check by hand`,
            );
          }
    }

    if (!out.length) continue;
    out.sort((a, b) => b.start - a.start);
    let next = text;
    /** @type {Set<string>} */
    const kinds = new Set();
    for (const e of out) {
      next = next.slice(0, e.start) + e.value + next.slice(e.end);
      counts[e.kind]++;
      kinds.add(e.kind);
    }
    if (next !== text) edits.set(file, { to: fileNew, text: next, kinds });
  }
  return { edits, counts, notes, wren, leftovers };
}

// ─── 3–4. execute ────────────────────────────────────────────────────────────

/** @param {string} root @param {string[]} args @param {string} [input] */
const git = (root, args, input) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", input, maxBuffer: 1 << 28 });

/** @param {string} root @param {Map<string, string>} moves */
function gitMove(root, moves) {
  // Batch by destination directory where the basename is kept.
  /** @type {Map<string, string[]>} */
  const groups = new Map();
  for (const [from, to] of moves) {
    mkdirSync(join(root, posix.dirname(to)), { recursive: true });
    if (posix.basename(from) === posix.basename(to)) {
      const d = posix.dirname(to);
      const sources = groups.get(d) ?? [];
      sources.push(from);
      groups.set(d, sources);
    } else git(root, ["mv", "--", from, to]);
  }
  for (const [dir, sources] of groups)
    for (let i = 0; i < sources.length; i += 200)
      git(root, ["mv", "--", ...sources.slice(i, i + 200), `${dir}/`]);
  // Drop directories the moves emptied.
  const emptied = new Set([...moves.keys()].map((f) => posix.dirname(f)));
  for (const d of [...emptied].sort((a, b) => b.length - a.length))
    for (let p = d; p !== "."; p = posix.dirname(p)) {
      try {
        if (readdirSync(join(root, p)).length) break;
        rmdirSync(join(root, p));
      } catch {
        break;
      }
    }
}

/** @param {string} root @param {string} message @param {string} [trailer] */
function commit(root, message, trailer) {
  git(root, ["commit", "-q", "-F", "-"], trailer ? `${message}\n\n${trailer}\n` : `${message}\n`);
}

/** Run the codemod. Returns the plan (and does it unless dryRun/check). */
/** @param {MigrationOptions} opts @returns {MigrationResult} */
export function migrate(opts) {
  const root = resolve(opts.root ?? ".");
  const map = opts.map ?? loadTreeMap(root, opts.mapPath ?? DEFAULT_MAP);
  const files = listFiles(root);
  const tree = makeTree(root, files);
  const log = opts.log ?? console.log;
  /** @type {MovePlan} */
  const plan = opts.check
    ? { moves: new Map(), errors: [], warnings: [], applied: [] }
    : planMoves(map, files, {
        ...tree,
        areas: opts.areas,
        newFiles: opts.newFiles,
        force: opts.force,
      });
  if (!opts.check && !opts.allowBehindMain) {
    // An area must see main's files too: a file main added under an old path
    // would otherwise stay there, and break when main merges (#1098).
    const behind = commitsBehindMain(root);
    if (behind) {
      const msg = `HEAD is ${String(behind)} commit(s) behind origin/main: merge origin/main first (gates green), then run the area (--allow-behind-main to override)`;
      if (opts.dryRun) plan.warnings.push(msg);
      else plan.errors.push(msg);
    }
  }
  if (plan.errors.length) return { ok: false, errors: plan.errors, plan };
  // --check and --new-files rename every module an applied area moved, so a
  // Wren import a merged branch (or an earlier run) left behind is found.
  const wr = wrenRenames(root, tree, map, plan.moves, opts.check || opts.newFiles);
  if (!opts.check) for (const [a, b] of generatedMoves(tree, wr)) plan.moves.set(a, b);
  const rw = planRewrites(root, tree, map, plan.moves, {
    entries: opts.check
      ? []
      : map.areas
          .filter((a) => opts.newFiles || opts.areas?.includes(a.id))
          .flatMap((a) => Object.entries(a.moves)),
    wren: wr.renames,
    wrenNotes: wr.notes,
    docs: opts.docs,
    docFiles: opts.docFiles,
    countDocs: opts.dryRun,
    check: opts.check,
  });
  /** @type {MigrationResult} */
  const result = { ok: true, errors: [], plan, rewrites: rw };
  if (opts.check) {
    // Anything at, or pointing at, an old path of an area that has run.
    const behind = planMoves(map, files, { ...tree, newFiles: true });
    result.errors = [
      ...[...behind.moves].map(([a, b]) => `${a}: still at an old path (→ ${b}); run --new-files`),
      ...behind.errors,
      ...[...rw.edits].map(
        ([f, edit]) =>
          `${f}: ${[...edit.kinds].join(", ")} still name moved paths; run --new-files`,
      ),
      ...rw.leftovers,
    ];
    result.ok = !result.errors.length;
    return result;
  }
  if (opts.dryRun) return result;

  if (opts.commit !== false) {
    const staged = spawnSync("git", ["diff", "--cached", "--quiet"], { cwd: root }).status;
    if (staged !== 0)
      return {
        ok: false,
        errors: ["the index has staged changes; commit or unstage them first"],
        plan,
      };
    const touched = new Set([...plan.moves.keys(), ...rw.edits.keys()]);
    const dirty = git(root, ["status", "--porcelain", "--untracked-files=no"])
      .split("\n")
      .map((l) => l.slice(3).split(" -> ").pop())
      .filter((f) => f && touched.has(f));
    if (dirty.length)
      return {
        ok: false,
        errors: [`files to move or edit have local changes: ${dirty.join(", ")}`],
        plan,
      };
  }
  const areas = opts.areas ?? [];
  const label = opts.newFiles ? "files added under old paths" : `area ${areas.join(", ")}`;
  const title = opts.newFiles
    ? ""
    : ` (${map.areas
        .filter((a) => areas.includes(a.id))
        .map((a) => a.title)
        .join("; ")})`;
  if (plan.moves.size) {
    gitMove(root, plan.moves);
    if (opts.commit !== false) commit(root, `chore(tree): move ${label}${title}`, opts.trailer);
  }
  /** @type {string[]} */
  const written = [];
  for (const [, e] of rw.edits) {
    writeFileSync(join(root, e.to), e.text);
    written.push(e.to);
  }
  /** @type {string[]} */
  const extra = [];
  if (!opts.newFiles) {
    // The map records what has run: --check and --new-files trust only this.
    map.areas = map.areas.map((a) =>
      areas.includes(a.id)
        ? {
            id: a.id,
            title: a.title,
            applied: true,
            ...(a.review ? { review: a.review } : {}),
            moves: a.moves,
          }
        : a,
    );
    if (!opts.map) {
      const mapFile = opts.mapPath ?? DEFAULT_MAP;
      writeFileSync(join(root, mapFile), `${JSON.stringify(map, null, 2)}\n`);
      extra.push(mapFile);
    }
  }
  if (
    rw.wren.size ||
    [...plan.moves.keys()].some(
      (f) => /(^|\/)wren\/gen\//.test(f) || isTaggedModule(root, plan.moves.get(f)),
    )
  ) {
    const gen = spawnSync("bun", ["scripts/build-wren-bindings.mjs"], {
      cwd: root,
      encoding: "utf8",
    });
    if (gen.status !== 0) log(`warning: build-wren-bindings failed:\n${gen.stdout}${gen.stderr}`);
    // Only paths that exist now or are still tracked after the moves: the
    // generated tree itself moves in area 5, and a pathspec naming nothing
    // makes `git add` fail after the move commit.
    for (const d of ["js/wren/generated", "sdk/wren/generated", "docs/wren/SIGNATURES.md"])
      if (existsSync(join(root, d)) || git(root, ["ls-files", "--", d]).trim()) extra.push(d);
  }
  const formattable = written.filter(
    (f) => /\.(ts|tsx|js|mjs|json)$/.test(f) && CODE_ROOTS.some((r) => f.startsWith(r)),
  );
  if (formattable.length && existsSync(join(root, "node_modules/.bin/oxfmt")))
    for (let i = 0; i < formattable.length; i += 200)
      spawnSync(
        join(root, "node_modules/.bin/oxfmt"),
        ["--write", "--threads=1", ...formattable.slice(i, i + 200)],
        {
          cwd: root,
        },
      );
  if (opts.commit !== false && (written.length || extra.length)) {
    for (let i = 0; i < written.length; i += 200)
      git(root, ["add", "--", ...written.slice(i, i + 200)]);
    if (extra.length) git(root, ["add", "--", ...extra]);
    if (spawnSync("git", ["diff", "--cached", "--quiet"], { cwd: root }).status !== 0)
      commit(root, `chore(tree): rewrite imports for ${label}`, opts.trailer);
  }
  return result;
}

/** How many commits origin/main has that HEAD lacks (0 without an origin/main). */
/** @param {string} root */
function commitsBehindMain(root) {
  const has = spawnSync("git", ["rev-parse", "--verify", "-q", "origin/main"], { cwd: root });
  if (has.status !== 0) return 0;
  const n = spawnSync("git", ["rev-list", "--count", "HEAD..origin/main"], {
    cwd: root,
    encoding: "utf8",
  });
  return Number(n.stdout.trim()) || 0;
}

/** @param {string} root @param {string | undefined} path */
function isTaggedModule(root, path) {
  if (!path || !/\.tsx?$/.test(path)) return false;
  try {
    return /^\s*\*\s*@wren-service\b/m.test(readFileSync(join(root, path), "utf8"));
  } catch {
    return false;
  }
}

// ─── CLI ─────────────────────────────────────────────────────────────────────

/** @param {MigrationResult} result @param {MigrationOptions} opts */
function report(result, opts) {
  const { plan, rewrites: rw } = result;
  const log = console.log;
  for (const w of plan.warnings) log(`warning: ${w}`);
  if (plan.applied.length) log(`already applied (skipped): ${plan.applied.join(", ")}`);
  for (const r of plan.review ?? []) log(`review: ${r}`);
  if (!opts.check) {
    log(`moves: ${String(plan.moves.size)} files`);
    if (opts.verbose) for (const [a, b] of plan.moves) log(`  ${a} → ${b}`);
  }
  if (!rw) return;
  const c = rw.counts;
  log(
    `rewrites: ${String(rw.edits.size)} files — specifiers ${String(c.import)} static, ${String(c.string)} path strings, ${String(c.template)} template prefixes, ${String(c.dynamic)} dynamic, ${String(c.type)} type, ${String(c.jsdoc)} jsdoc, ${String(c.url)} new URL, ${String(c.stale)} stale; ${String(c.mention)} path mentions; ${String(c.wren)} Wren imports` +
      (opts.docs
        ? `; ${String(c.docMention)} doc mentions`
        : c.docMention
          ? ` (${String(c.docMention)} doc mentions left for --docs)`
          : ""),
  );
  if (rw.wren.size)
    log(`Wren modules: ${[...rw.wren].map(([a, b]) => `"${a}" → "${b}"`).join(", ")}`);
  if (opts.verbose)
    for (const [f, e] of rw.edits)
      log(`  ${f}${e.to !== f ? ` (→ ${e.to})` : ""}: ${[...e.kinds].join(", ")}`);
  for (const n of rw.notes) log(`note: ${n}`);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  /** @param {string} n */
  const flag = (n) => args.includes(n);
  /** @param {string} n */
  const values = (n) => args.flatMap((a, i) => (a === n ? [args[i + 1]] : []));
  const areas = values("--area").flatMap((v) => v.split(","));
  const opts = {
    root: values("--root").at(0),
    mapPath: values("--map").at(0),
    areas,
    dryRun: flag("--dry-run"),
    check: flag("--check"),
    newFiles: flag("--new-files"),
    docs: flag("--docs"),
    force: flag("--force"),
    verbose: flag("--verbose"),
    commit: !flag("--no-commit"),
    trailer: values("--trailer").at(0),
    docFiles: values("--doc-file"),
    allowBehindMain: flag("--allow-behind-main"),
  };
  if (!opts.check && !opts.newFiles && !areas.length) {
    console.error("migrate-tree: choose --area <id>, --check or --new-files (see the header)");
    process.exit(2);
  }
  const result = migrate(opts);
  if (!opts.check || !result.ok) report(result, opts);
  if (!result.ok) {
    for (const e of result.errors) console.error(`✗ ${e}`);
    process.exit(1);
  }
  if (opts.check)
    console.log("✓ migrate-tree --check: no specifier, path or Wren import names a moved file.");
  if (flag("--unmapped")) {
    // Files the finished map would leave under js/ (the root area 7 retires).
    const root = resolve(opts.root ?? ".");
    const mapper = createPathMapper(loadTreeMap(root, opts.mapPath ?? DEFAULT_MAP));
    const left = listFiles(root).filter((f) => mapper.final(f).startsWith("js/"));
    for (const f of left) console.log(`unmapped: ${f}`);
    console.log(`${String(left.length)} files have no destination in the map.`);
  }
}
