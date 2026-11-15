// Mechanical detectors for the Wrench app-coverage report (G8,
// docs/superpowers/plans/2026-09-23-wrench-coverage-track.md § 4.3 / § G8).
//
// Each detector answers one yes/no question by reading the GENERATED tree
// (sdk/wren/generated/**, produced by scripts/build-wren-bindings.mjs), the
// Wrench runtime's own TypeScript types (through the TypeScript 6 checker —
// `typescript-api`; TypeScript 7 has no programmatic API), or, for one gap
// with no per-file home (L6), the runtime's own import graph. Nothing here
// guesses: a detector that cannot find what it's looking for throws, so a
// rename shows up as a crash, never a silently wrong "still open".
//
// Every detector is a plain predicate; a gap whose closure needs several
// facts (L3's file-type fields, C1's five chrome widgets) is one detector
// that takes several names and requires all of them, not several gap rows
// ANDed outside this module — see closure.mjs for how a gap's `detector` +
// `args` map onto a call here.
//
// `createDetectors()` builds one TypeScript program and reads the generated
// modules once, then returns synchronous predicates. Safe to import under
// `bun test`: no network, DOM or VFS access, only `fs`/`typescript-api` reads
// relative to `root`.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript-api";
import { GENERATED_MODULES } from "../../sdk/wren/generated/index.ts";
import { DESIGNER_CONTROLS } from "../../sdk/wren/generated/designer/index.ts";

/** Every generated descriptor (service/class/value/topic), flattened once. */
function allDescriptors() {
  return GENERATED_MODULES.flatMap((m) => m.descriptors);
}

/** A descriptor's own member names: static/instance methods, props,
 *  constants, statics and fields — however that descriptor kind spells them
 *  (sdk/wren/bindings/define.ts). */
/** @param {ReturnType<typeof allDescriptors>[number]} desc */
function memberNames(desc) {
  const names = new Set();
  for (const key of Object.keys("methods" in desc ? desc.methods : {})) names.add(key);
  for (const key of Object.keys("props" in desc ? desc.props : {})) names.add(key);
  for (const key of Object.keys("constants" in desc ? desc.constants : {})) names.add(key);
  for (const key of Object.keys("statics" in desc ? desc.statics : {})) names.add(key);
  for (const key of Object.keys("staticProps" in desc ? desc.staticProps : {})) names.add(key);
  const fields = "allFields" in desc ? desc.allFields : "fields" in desc ? desc.fields : {};
  if (typeof fields === "object" && fields !== null)
    for (const key of Object.keys(fields)) names.add(key);
  return names;
}

/** Recursively lists `.ts` files under `dir` (skipping `*.test.ts`). */
/** @param {string} dir
 * @returns {string[]} */
function tsFilesUnder(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...tsFilesUnder(path));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

/** Reads a TypeScript type's property names through a real compiler program
 *  (so a rename shows up as a missing property, never a stale hand list). */
/** @param {string} root */
function buildTypeReader(root) {
  const config = ts.readConfigFile("tsconfig.json", (path) => ts.sys.readFile(path));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const files = ["sdk/system/apps.ts", "sdk/wren/runtime/project-model.ts"];
  const program = ts.createProgram(files, parsed.options);
  const checker = program.getTypeChecker();

  /** @param {string} fileName */
  function moduleExports(fileName) {
    const source = program.getSourceFile(fileName);
    if (!source) throw new Error(`wrench-coverage: no compiler module for ${fileName}`);
    const symbol = checker.getSymbolAtLocation(source);
    if (!symbol) throw new Error(`wrench-coverage: ${fileName} has no module symbol`);
    return checker.getExportsOfModule(symbol);
  }

  /** Property names of the Nth (0-based) parameter's type of an exported
   *  function (`registerDynamicApp`'s manifest is parameter 1). */
  /** @param {string} fileName
   * @param {string} functionName
   * @param {number} paramIndex */
  function functionParamProps(fileName, functionName, paramIndex) {
    const exp = moduleExports(fileName).find((e) => e.name === functionName);
    if (!exp) throw new Error(`wrench-coverage: no export ${functionName} in ${fileName}`);
    const fnType = checker.getTypeOfSymbolAtLocation(
      exp,
      exp.valueDeclaration ??
        program.getSourceFile(fileName) ??
        (() => {
          throw new Error(`Missing source: ${fileName}`);
        })(),
    );
    const sig = fnType.getCallSignatures().at(0);
    if (!sig) throw new Error(`wrench-coverage: ${functionName} has no call signature`);
    const param = sig.getParameters().at(paramIndex);
    if (!param)
      throw new Error(`wrench-coverage: ${functionName} has no parameter ${String(paramIndex)}`);
    const paramType = checker.getTypeOfSymbolAtLocation(
      param,
      param.valueDeclaration ?? sig.getDeclaration(),
    );
    return new Set(
      checker.getPropertiesOfType(checker.getNonNullableType(paramType)).map((p) => p.name),
    );
  }

  /** Property names of an exported interface/type alias. */
  /** @param {string} fileName
   * @param {string} typeName */
  function interfaceProps(fileName, typeName) {
    const exp = moduleExports(fileName).find((e) => e.name === typeName);
    if (!exp) throw new Error(`wrench-coverage: no export ${typeName} in ${fileName}`);
    const type = checker.getDeclaredTypeOfSymbol(exp);
    return new Set(checker.getPropertiesOfType(type).map((p) => p.name));
  }

  return { functionParamProps, interfaceProps };
}

/**
 * Builds the detector table. `root` is the repo root (cwd in practice); a
 * test may pass a fixture root that has its own tsconfig.json.
 */
export function createDetectors(root = process.cwd()) {
  const descriptors = allDescriptors();
  const generatedNames = new Set(descriptors.map((d) => ("name" in d ? d.name : undefined)));
  const byModulePath = new Map(GENERATED_MODULES.map((m) => [m.path, m]));
  const controlWidgets = new Set(DESIGNER_CONTROLS.filter((c) => !c.tray).map((c) => c.widget));
  const typeReader = buildTypeReader(root);
  const registerDynamicAppFields = typeReader.functionParamProps(
    "sdk/system/apps.ts",
    "registerDynamicApp",
    1,
  );
  const appSpecFields = typeReader.interfaceProps("sdk/wren/runtime/project-model.ts", "AppSpec");

  /** @param {string} file */
  const moduleByFile = (file) => [...byModulePath.values()].find((m) => m.file === file);

  return {
    /** Every named widget is a Wrench Toolbox control today (placeable on a
     *  form) — the mechanical reading of "a widget is generated / a Toolbox
     *  control" from § 4.3. */
    /** @param {string[]} names */
    controls(...names) {
      return names.every((name) => controlWidgets.has(name));
    },
    /** Every named class is generated at all (a service/class/value the
     *  widget or a sibling of it became), even if none is yet a placeable
     *  control — used for domain widgets no @wren-control tag reaches. */
    /** @param {string[]} names */
    generatedClasses(...names) {
      return names.every((name) => generatedNames.has(name));
    },
    /** A `@wren-service` module was generated from every named TypeScript
     *  path (e.g. "sdk/system/audio.ts"), reachable from Wren as
     *  `import "<path>"`. */
    /** @param {string[]} files */
    services(...files) {
      return files.every((file) => moduleByFile(file) !== undefined);
    },
    /** The service/class/value generated from `file` has a member (method,
     *  prop, constant, static or field) named `member`. Throws if `file`
     *  was never generated — that's a different question (`services`). */
    /** @param {string} file
     * @param {string} member */
    serviceMember(file, member) {
      const found = moduleByFile(file);
      if (!found) throw new Error(`wrench-coverage: ${file} is not generated`);
      return found.descriptors.some((d) => memberNames(d).has(member));
    },
    /** `registerDynamicApp`'s manifest parameter type carries every named
     *  field — the made-app registration contract (L2 scheme, L3 opens/
     *  openExts/creates, L4 verbs, S7 packages). */
    /** @param {string[]} names */
    registerDynamicAppFields(...names) {
      return names.every((name) => registerDynamicAppFields.has(name));
    },
    /** The Wrench runtime's per-project `AppSpec` (Project Properties ▸ App)
     *  carries every named field (L7 document, L8 launch). */
    /** @param {string[]} names */
    appSpecFields(...names) {
      return names.every((name) => appSpecFields.has(name));
    },
    /** L5 (tray-resident made apps): the project can declare `closeToTray`
     *  AND the runtime can reach a tray icon at all (`system/tray`
     *  generated) — either alone is not the capability. */
    trayResidentAppSupport() {
      return appSpecFields.has("closeToTray") && moduleByFile("sdk/system/tray.ts") !== undefined;
    },
    /** L6 (wallpaper/saver/game project kind): per Decision 2 this needs no
     *  new project/unit kind, only the runtime reaching the desktop layer
     *  every TS wallpaper/saver mounts on (`sdk/system/wallpaper.ts`'s
     *  `mountDesktopLayer`) — checked by grepping the runtime's own import
     *  graph, since nothing generated names it. */
    /** @param {string} modulePathFragment */
    runtimeImports(modulePathFragment) {
      const runtimeDir = join(root, "sdk/wren/runtime");
      return tsFilesUnder(runtimeDir).some((file) =>
        readFileSync(file, "utf8").includes(modulePathFragment),
      );
    },
    /** S10 (clipboard beyond text): the generated `Clipboard` service has any
     *  member beyond its current text-only four (`lastCopied`, `read`,
     *  `writeRaw`, `write`) — checked as "grew past the known baseline"
     *  rather than a guessed future name, so it flips however the capability
     *  is eventually spelled. */
    clipboardBeyondText() {
      const found = moduleByFile("sdk/system/clipboard.ts");
      if (!found) throw new Error("wrench-coverage: sdk/system/clipboard.ts is not generated");
      const textOnly = new Set(["lastCopied", "read", "writeRaw", "write"]);
      return found.descriptors.some((d) => [...memberNames(d)].some((n) => !textOnly.has(n)));
    },
    /** A generated `*ChangeEvent` value class exists — evidence that bus
     *  properties (`BusProperty<T>`, sdk/system/bus.ts) generate as a paired
     *  static prop + `on<Name>Change` event rather than one host call per
     *  read, which is what closes P2 (property-read round trips) by
     *  construction: a value crosses whole, not field by field. */
    busPropertyChangeEvent() {
      return descriptors.some((d) => d.kind === "value" && d.name.endsWith("ChangeEvent"));
    },
    /** A standing architectural fact with no per-file home to check: P3
     *  (engine-class compute) is impossible in principle, not merely
     *  unimplemented yet — see the gap analysis's "Inherently poor fit". */
    /** @param {boolean} value */
    always(value) {
      return value;
    },
  };
}
