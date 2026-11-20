#!/usr/bin/env bun
// Generates the Wren bindings from the TypeScript source (bindings plan § 5):
// every module whose file-level JSDoc says `@wren-service` becomes a Wren
// module named after its path (sdk/wren/gen/module-path.ts), written to the
// committed tree sdk/wren/generated/ (one file per Wren class), plus the
// docs/wren/SIGNATURES.md digest. See .claude/rules/wren.md § Bindings.
//
//   bun scripts/build-wren-bindings.mjs              regenerate
//   bun scripts/build-wren-bindings.mjs --check      fail if stale or erroring
//                                                   (bun run typecheck)
//   bun scripts/build-wren-bindings.mjs --explain X  print the IR of class/service X
//   bun scripts/build-wren-bindings.mjs --undocumented
//                                                   list exposed members with no @example
//                                                   (a member with no JSDoc description
//                                                   already fails generation)
//
// Options (tests): --root <dir> reads and writes another tree.

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { GenerationError, findTaggedModules, readProgram } from "../sdk/wren/gen/program.ts";
import { GENERATED_DIR, emitProgram } from "../sdk/wren/gen/emit-ts.ts";
import { emitDesigner, probeDesigner } from "../sdk/wren/gen/designer.ts";
import { emitWrenTrayKinds, wrenTrayDeclarations } from "../sdk/wren/gen/tray-kinds.ts";
import { STDLIB_MODULE_FILES } from "../sdk/wren/stdlib-files.ts";

const args = process.argv.slice(2);
/** @param {string} name */
const flag = (name) => args.includes(name);
/** @param {string} name */
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const root = option("--root") ?? join(import.meta.dirname, "..");
const check = flag("--check");
const signaturesPath = join(root, "docs/wren/SIGNATURES.md");

/** Every file under `dir` (repo-relative paths).
 * @param {string} dir */
function listFiles(dir) {
  /** @type {string[]} */
  const out = [];
  /** @param {string} d */
  const walk = (d) => {
    if (!existsSync(join(root, d))) return;
    for (const entry of readdirSync(join(root, d), { withFileTypes: true })) {
      const rel = `${d}/${entry.name}`;
      if (entry.isDirectory()) walk(rel);
      else out.push(rel);
    }
  };
  walk(dir);
  return out.sort();
}

/** Format generated sources with the repo's oxfmt config. */
/** @param {ReadonlyMap<string,string>} files */
function format(files) {
  const tmp = mkdtempSync(join(tmpdir(), "wren-gen-"));
  try {
    for (const [path, text] of files) {
      mkdirSync(dirname(join(tmp, path)), { recursive: true });
      writeFileSync(join(tmp, path), text);
    }
    const oxfmt = join(root, "node_modules/.bin/oxfmt");
    const run = spawnSync(
      existsSync(oxfmt) ? oxfmt : "oxfmt",
      ["--write", "--threads=1", "-c", join(root, ".oxfmtrc.json"), tmp],
      { encoding: "utf8" },
    );
    if (run.status !== 0) throw new Error(`oxfmt failed:\n${run.stdout}${run.stderr}`);
    /** @type {Map<string,string>} */
    const out = new Map();
    for (const path of files.keys()) out.set(path, readFileSync(join(tmp, path), "utf8"));
    return out;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** @type {ReturnType<typeof readProgram>} */
let program;
try {
  program = readProgram(root, findTaggedModules(root));
} catch (error) {
  if (error instanceof GenerationError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}

if (flag("--explain")) {
  const name = option("--explain");
  for (const m of program.modules) {
    if (m.service?.name === name)
      console.log(JSON.stringify({ module: m.module, ...m.service }, null, 2));
    for (const c of m.classes) if (c.name === name) console.log(JSON.stringify(c, null, 2));
  }
  process.exit(0);
}

if (flag("--undocumented")) {
  /** @param {{docs:string}} doc */
  const hasExample = (doc) => /```wren/.test(doc.docs);
  /** @type {string[]} */
  const missing = [];
  /** @param {string} where @param {{docs:string}} doc */
  const note = (where, doc) => {
    if (!hasExample(doc)) missing.push(where);
  };
  for (const m of program.modules) {
    if (m.service) {
      note(`${m.module} ${m.service.name}`, m.service);
      for (const f of m.service.functions) note(`${m.module} ${m.service.name}.${f.name}`, f);
    }
    for (const c of m.classes) {
      note(`${m.module} ${c.name}`, c);
      for (const f of [...c.statics, ...c.methods]) note(`${m.module} ${c.name}.${f.name}`, f);
    }
  }
  console.log(missing.length ? missing.join("\n") : "every class and method has an example");
  process.exit(0);
}

/** @param {unknown} value @returns {value is Record<string,unknown>} */
function isModuleNamespace(value) {
  return typeof value === "object" && value !== null;
}
// The designer's metadata: the probe builds each @wren-control widget and
// reads its Properties rows' defaults.
const designer = await probeDesigner(program, async (file) => {
  /** @type {unknown} */
  const namespace = await import(pathToFileURL(join(root, file)).href);
  if (!isModuleNamespace(namespace)) throw new TypeError(`Expected module namespace for ${file}`);
  return namespace;
});
if (designer.problems.length) {
  console.error(`Wren binding generation failed:\n  ${designer.problems.join("\n  ")}`);
  process.exit(1);
}
// The tray kinds the Wren library modules declare (#tray attributes).
const tray = wrenTrayDeclarations(
  Object.entries(STDLIB_MODULE_FILES)
    .filter(([, file]) => existsSync(join(root, file)))
    .map(([module, file]) => ({ module, file, source: readFileSync(join(root, file), "utf8") })),
);
if (tray.problems.length) {
  console.error(`Wren binding generation failed:\n  ${tray.problems.join("\n  ")}`);
  process.exit(1);
}
let emitted;
try {
  emitted = emitProgram(program);
} catch (error) {
  // What the IR allows but no adapter can be written for (an app service
  // that would import its app): a generation failure, not a crash.
  console.error(
    `Wren binding generation failed:\n  ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}
const files = format(
  new Map([...emitted, ...emitDesigner(designer.controls), ...emitWrenTrayKinds(tray)]),
);
const existing = listFiles(GENERATED_DIR);

if (check) {
  const problems = [];
  for (const [path, text] of files) {
    const have = existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : null;
    if (have === null) problems.push(`missing ${path}`);
    else if (have !== text) problems.push(`stale ${path}`);
  }
  for (const path of existing) if (!files.has(path)) problems.push(`left over ${path}`);
  if (problems.length) {
    console.error(
      `The generated Wren bindings are stale; run bun run build:wren-bindings and commit the result.\n  ${problems.join("\n  ")}`,
    );
    process.exit(1);
  }
} else {
  for (const path of existing) if (!files.has(path)) rmSync(join(root, path));
  for (const [path, text] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    const full = join(root, path);
    if (!existsSync(full) || readFileSync(full, "utf8") !== text) writeFileSync(full, text);
  }
}

// SIGNATURES.md: from the (now current) generated descriptors, plus the
// descriptor sets not generated yet (Wrench's object model, until G1).
/** @type {unknown} */
const signaturesModule = await import(
  pathToFileURL(join(root, "sdk", "wren", "signatures-document.ts")).href
);
if (
  !isModuleNamespace(signaturesModule) ||
  typeof signaturesModule.signaturesDocument !== "function"
)
  throw new TypeError("Signature document module has no signaturesDocument function");
/** @type {unknown} */
const documentResult = await Reflect.apply(signaturesModule.signaturesDocument, undefined, []);
if (typeof documentResult !== "string")
  throw new TypeError("Signature document result is not text");
const markdown = documentResult;
// docs/wren/declarations/: each module as body-less annotated Wren (T9b).
// (A test's --root tree has none.)
const declarationsModule = option("--root")
  ? null
  : await import("../sdk/wren/declarations-document.ts");
/** @type {Map<string,string>} */
let declarations;
if (declarationsModule) declarations = declarationsModule.declarationFiles();
else declarations = new Map();
const existingDeclarations = declarationsModule
  ? listFiles(declarationsModule.DECLARATIONS_DIR)
  : [];
if (check) {
  const current = existsSync(signaturesPath) ? readFileSync(signaturesPath, "utf8") : "";
  if (current !== markdown) {
    console.error(
      "docs/wren/SIGNATURES.md is stale; run bun run build:wren-bindings and commit it.",
    );
    process.exit(1);
  }
  const stale = [
    ...[...declarations]
      .filter(([path, text]) => {
        const full = join(root, path);
        return !existsSync(full) || readFileSync(full, "utf8") !== text;
      })
      .map(([path]) => `stale ${path}`),
    ...existingDeclarations.filter((p) => !declarations.has(p)).map((p) => `left over ${p}`),
  ];
  if (stale.length) {
    console.error(
      `The Wren declaration files are stale; run bun run build:wren-bindings and commit them.\n  ${stale.join("\n  ")}`,
    );
    process.exit(1);
  }
} else {
  mkdirSync(dirname(signaturesPath), { recursive: true });
  writeFileSync(signaturesPath, markdown);
  for (const path of existingDeclarations) if (!declarations.has(path)) rmSync(join(root, path));
  for (const [path, text] of declarations) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const count = program.modules.reduce((n, m) => n + m.classes.length + (m.service ? 1 : 0), 0);
  console.log(
    `wren bindings: ${String(program.modules.length)} modules, ${String(count)} classes → ${relative(root, join(root, GENERATED_DIR))}/`,
  );
}
