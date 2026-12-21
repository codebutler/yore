#!/usr/bin/env bun
// Generates committed typed cross-app clients (`sdk/system/scripting/clients.ts`)
// from each app's `manifest.ts` `verbs:` block and (when present) the Zod
// `verb(input, output, run)` definitions in `apps/<id>/scripting.ts`, and from
// the `app.verbs` of each shipped Wrench app (`apps/<dir>/<dir>.wap`).
//
// See `docs/app-isolation.md` §4 and issue #2712.
//
//   bun scripts/build-app-clients.mjs          regenerate sdk/system/scripting/clients.ts
//   bun scripts/build-app-clients.mjs --check  fail if out of date (runs in typecheck)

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
import ts from "typescript-api";
import { pascalCaseLabel } from "../sdk/system/scripting/dictionary.ts";
import { parseProject } from "../sdk/wren/runtime/project-model.ts";

const OUT_REL = "sdk/system/scripting/clients.ts";

/** @typedef {{ type: string; optional?: boolean; of?: TypeSpec; fields?: Record<string, TypeSpec>; options?: string[]; anyOf?: TypeSpec[] }} TypeSpec */
/** @typedef {{ name: string; description: string; inputType: string | null; inputOptional: boolean; outputType: string }} VerbClientIR */
/** @typedef {{ appId: string; className: string; verbs: VerbClientIR[] }} AppClientIR */

/** Extract a static string literal (or `+` concatenation of string literals).
 * @param {ts.Expression} expr
 * @returns {string | null} */
function readStringLiteral(expr) {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text;
  if (ts.isParenthesizedExpression(expr)) return readStringLiteral(expr.expression);
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = readStringLiteral(expr.left);
    const right = readStringLiteral(expr.right);
    if (left !== null && right !== null) return left + right;
  }
  return null;
}

/** Extract a property's name string from an ObjectLiteralElementLike.
 * @param {ts.PropertyName} name */
function propName(name) {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return null;
}

/** Find a named property initializer on an ObjectLiteralExpression.
 * @param {ts.ObjectLiteralExpression} obj
 * @param {string} key */
function getObjProp(obj, key) {
  for (const prop of obj.properties) {
    if (ts.isPropertyAssignment(prop) && propName(prop.name) === key) {
      return prop.initializer;
    }
  }
  return null;
}

/** Parse a static manifest TypeSpec expression into a plain TypeSpec object.
 * @param {ts.Expression} expr
 * @returns {TypeSpec} */
function readManifestTypeSpec(expr) {
  const str = readStringLiteral(expr);
  if (str !== null) return { type: str };
  if (ts.isObjectLiteralExpression(expr)) {
    /** @type {TypeSpec} */
    const spec = { type: "any" };
    const typeExpr = getObjProp(expr, "type");
    if (typeExpr) {
      const t = readStringLiteral(typeExpr);
      if (t !== null) spec.type = t;
    }
    const optExpr = getObjProp(expr, "optional");
    if (optExpr?.kind === ts.SyntaxKind.TrueKeyword) spec.optional = true;
    const defExpr = getObjProp(expr, "default");
    if (defExpr) spec.optional = true;
    const ofExpr = getObjProp(expr, "of");
    if (ofExpr) spec.of = readManifestTypeSpec(ofExpr);
    const fieldsExpr = getObjProp(expr, "fields");
    if (fieldsExpr && ts.isObjectLiteralExpression(fieldsExpr)) {
      /** @type {Record<string, TypeSpec>} */
      const fields = {};
      for (const p of fieldsExpr.properties) {
        if (!ts.isPropertyAssignment(p)) continue;
        const k = propName(p.name);
        if (k) fields[k] = readManifestTypeSpec(p.initializer);
      }
      spec.fields = fields;
    }
    const optionsExpr = getObjProp(expr, "options");
    if (optionsExpr && ts.isArrayLiteralExpression(optionsExpr)) {
      const opts = optionsExpr.elements
        .map((el) => readStringLiteral(el))
        .filter(/** @param {string | null} s @returns {s is string} */ (s) => s !== null);
      if (opts.length) spec.options = opts;
    }
    const anyOfExpr = getObjProp(expr, "anyOf");
    if (anyOfExpr && ts.isArrayLiteralExpression(anyOfExpr)) {
      spec.anyOf = anyOfExpr.elements.map((el) => readManifestTypeSpec(el));
    }
    return spec;
  }
  return { type: "any" };
}

/** Convert a manifest TypeSpec into a self-contained TypeScript type string.
 * @param {TypeSpec} spec
 * @param {boolean} isReturn
 * @returns {string} */
function manifestSpecToTs(spec, isReturn) {
  switch (spec.type) {
    case "string":
    case "mailKind":
    case "path":
    case "color":
    case "text":
      return "string";
    case "int":
    case "num":
      return "number";
    case "bool":
      return "boolean";
    case "void":
      return "void";
    case "enum":
      return spec.options?.length
        ? spec.options.map((o) => JSON.stringify(o)).join(" | ")
        : "string";
    case "oneOf":
      return spec.anyOf?.length
        ? spec.anyOf.map((a) => manifestSpecToTs(a, isReturn)).join(" | ")
        : "JsonValue";
    case "list": {
      const elem = spec.of ? manifestSpecToTs(spec.of, isReturn) : "JsonValue";
      const wrapped = elem.includes(" | ") ? `(${elem})` : elem;
      return isReturn ? `${wrapped}[]` : `readonly ${wrapped}[]`;
    }
    case "record":
    case "value": {
      if (spec.fields) {
        const entries = Object.entries(spec.fields).map(([k, f]) => {
          const key = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? k : JSON.stringify(k);
          return `${key}${f.optional ? "?" : ""}: ${manifestSpecToTs(f, isReturn)}`;
        });
        return entries.length ? `{ ${entries.join("; ")} }` : "Record<string, JsonValue>";
      }
      const val = spec.of ? manifestSpecToTs(spec.of, isReturn) : "JsonValue";
      return `Record<string, ${val}>`;
    }
    case "any":
    default:
      return "JsonValue";
  }
}

/** Render a TypeScript `ts.Type` from a `verb()` schema into a self-contained
 *  type string that needs no external imports beyond `JsonValue`.
 * @param {ts.TypeChecker} checker
 * @param {ts.Type} type
 * @param {Set<ts.Type>} seen
 * @returns {string} */
function renderResolvedType(checker, type, seen = new Set()) {
  if (type.flags & ts.TypeFlags.Never) return "never";
  if (type.flags & ts.TypeFlags.Void) return "void";
  if (type.flags & ts.TypeFlags.Undefined) return "undefined";
  if (type.flags & ts.TypeFlags.Null) return "null";
  if (type.flags & ts.TypeFlags.String) return "string";
  if (type.flags & ts.TypeFlags.Number) return "number";
  if (type.flags & ts.TypeFlags.Boolean) return "boolean";
  if (type.flags & ts.TypeFlags.StringLiteral) {
    return JSON.stringify(/** @type {ts.StringLiteralType} */ (type).value);
  }
  if (type.flags & ts.TypeFlags.NumberLiteral) {
    return String(/** @type {ts.NumberLiteralType} */ (type).value);
  }
  if (type.flags & ts.TypeFlags.BooleanLiteral) {
    return checker.typeToString(type);
  }
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return "JsonValue";
  if (seen.has(type)) return "JsonValue";
  seen.add(type);
  try {
    if (type.isUnion()) {
      const parts = type.types.map((t) => renderResolvedType(checker, t, new Set(seen)));
      // Collapse `true | false` back to `boolean`.
      const hasTrue = parts.includes("true");
      const hasFalse = parts.includes("false");
      /** @type {string[]} */
      const deduped = [];
      for (const p of parts) {
        if (hasTrue && hasFalse && (p === "true" || p === "false")) {
          if (!deduped.includes("boolean")) deduped.push("boolean");
          continue;
        }
        if (!deduped.includes(p)) deduped.push(p);
      }
      return deduped.join(" | ");
    }
    if (checker.isTupleType(type)) {
      const args = checker.getTypeArguments(/** @type {ts.TypeReference} */ (type));
      return `[${args.map((t) => renderResolvedType(checker, t, new Set(seen))).join(", ")}]`;
    }
    if (checker.isArrayType(type)) {
      const args = checker.getTypeArguments(/** @type {ts.TypeReference} */ (type));
      const elem = args[0] ? renderResolvedType(checker, args[0], new Set(seen)) : "JsonValue";
      return elem.includes(" | ") ? `(${elem})[]` : `${elem}[]`;
    }
    const props = type.getProperties();
    const stringIndex = type.getStringIndexType();
    if (props.length === 0 && stringIndex) {
      return `Record<string, ${renderResolvedType(checker, stringIndex, new Set(seen))}>`;
    }
    if (props.length > 0) {
      const fields = props.map((sym) => {
        const optional = Boolean(sym.flags & ts.SymbolFlags.Optional);
        const rawPropType = checker.getTypeOfSymbol(sym);
        const propType = optional ? checker.getNonNullableType(rawPropType) : rawPropType;
        // Preserve explicit `| null` when nullable optional (`T | null | undefined`).
        const includesNull =
          optional &&
          rawPropType.isUnion() &&
          rawPropType.types.some((t) => Boolean(t.flags & ts.TypeFlags.Null));
        let rendered = renderResolvedType(checker, propType, new Set(seen));
        if (includesNull && !rendered.split(" | ").includes("null")) rendered += " | null";
        const key = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(sym.name)
          ? sym.name
          : JSON.stringify(sym.name);
        return `${key}${optional ? "?" : ""}: ${rendered}`;
      });
      return `{ ${fields.join("; ")} }`;
    }
    return "Record<string, JsonValue>";
  } finally {
    seen.delete(type);
  }
}

/** Extract resolved input/output types for `export const verbs = { ... }` in
 *  `apps/<id>/scripting.ts` using the TypeScript type checker.
 * @param {string} root
 * @param {string[]} scriptingFiles */
function inspectScriptingModules(root, scriptingFiles) {
  /** @type {Map<string, Map<string, { inputType: string | null; inputOptional: boolean; outputType: string }>>} */
  const byFile = new Map();
  if (scriptingFiles.length === 0) return byFile;
  const program = ts.createProgram(scriptingFiles, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ES2022,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ["lib.es2022.d.ts", "lib.webworker.d.ts"],
    types: [],
    strict: true,
    noEmit: true,
    allowJs: true,
    skipLibCheck: true,
    allowImportingTsExtensions: true,
    baseUrl: root,
  });
  const checker = program.getTypeChecker();
  for (const file of scriptingFiles) {
    const sf = program.getSourceFile(file);
    if (!sf) continue;
    const modSym = checker.getSymbolAtLocation(sf);
    if (!modSym) continue;
    const verbsSym = checker.getExportsOfModule(modSym).find((s) => s.name === "verbs");
    if (!verbsSym) continue;
    const verbsType = checker.getTypeOfSymbolAtLocation(verbsSym, sf);
    /** @type {Map<string, { inputType: string | null; inputOptional: boolean; outputType: string }>} */
    const map = new Map();
    for (const verbProp of verbsType.getProperties()) {
      const defType = checker.getTypeOfSymbolAtLocation(verbProp, sf);
      const runSym = defType.getProperty("run");
      if (!runSym) continue;
      const runType = checker.getTypeOfSymbolAtLocation(runSym, sf);
      const sig = runType.getCallSignatures()[0];
      if (!sig) continue;
      const paramSym = sig.parameters[0];
      /** @type {string | null} */
      let inputType = null;
      let inputOptional = true;
      if (paramSym) {
        const paramType = checker.getTypeOfSymbolAtLocation(paramSym, sf);
        const props = paramType.getProperties();
        const rawStringIndex = paramType.getStringIndexType();
        const stringIndex =
          rawStringIndex && !(rawStringIndex.flags & ts.TypeFlags.Never) ? rawStringIndex : null;
        if (props.length > 0 || stringIndex) {
          inputType = renderResolvedType(checker, paramType);
          inputOptional =
            props.every((p) => Boolean(p.flags & ts.SymbolFlags.Optional)) && !stringIndex;
        }
      }
      const rawReturn = sig.getReturnType();
      const awaited = checker.getAwaitedType(rawReturn) ?? rawReturn;
      const outputType = renderResolvedType(checker, awaited);
      map.set(verbProp.name, { inputType, inputOptional, outputType });
    }
    byFile.set(file, map);
  }
  return byFile;
}

/** Discover all apps with `verbs:` in `apps/<id>/manifest.ts` and build client IR.
 * @param {string} root
 * @returns {AppClientIR[]} */
export function collectAppClients(root) {
  const appsDir = join(root, "apps");
  const appIds = readdirSync(appsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  /** @type {Array<{ appId: string; className: string; manifestVerbs: Array<{ name: string; description: string; args: Record<string, TypeSpec>; returns: TypeSpec }>; scriptingFile: string | null }>} */
  const rawApps = [];
  /** @type {string[]} */
  const scriptingFiles = [];

  for (const appId of appIds) {
    const manifestPath = join(appsDir, appId, "manifest.ts");
    if (!existsSync(manifestPath)) continue;
    const source = ts.createSourceFile(
      manifestPath,
      readFileSync(manifestPath, "utf8"),
      ts.ScriptTarget.ES2022,
      true,
      ts.ScriptKind.TS,
    );
    /** @type {ts.ObjectLiteralExpression | null} */
    let manifestObj = null;
    for (const stmt of source.statements) {
      if (!ts.isVariableStatement(stmt)) continue;
      for (const decl of stmt.declarationList.declarations) {
        if (
          ts.isIdentifier(decl.name) &&
          decl.name.text === "manifest" &&
          decl.initializer &&
          ts.isObjectLiteralExpression(decl.initializer)
        ) {
          manifestObj = decl.initializer;
        }
      }
    }
    if (!manifestObj) continue;
    const verbsExpr = getObjProp(manifestObj, "verbs");
    if (!verbsExpr || !ts.isObjectLiteralExpression(verbsExpr)) continue;

    const labelExpr = getObjProp(manifestObj, "label");
    const scriptClassExpr = getObjProp(manifestObj, "scriptClass");
    const label = labelExpr ? readStringLiteral(labelExpr) : null;
    const scriptClass = scriptClassExpr ? readStringLiteral(scriptClassExpr) : null;
    const className = scriptClass || pascalCaseLabel(label, appId);

    /** @type {Array<{ name: string; description: string; args: Record<string, TypeSpec>; returns: TypeSpec }>} */
    const manifestVerbs = [];
    for (const prop of verbsExpr.properties) {
      if (!ts.isPropertyAssignment(prop)) continue;
      const name = propName(prop.name);
      if (!name || !ts.isObjectLiteralExpression(prop.initializer)) continue;
      const descExpr = getObjProp(prop.initializer, "description");
      const description = (descExpr ? readStringLiteral(descExpr) : null) ?? "";
      /** @type {Record<string, TypeSpec>} */
      const args = {};
      const argsExpr = getObjProp(prop.initializer, "args");
      if (argsExpr && ts.isObjectLiteralExpression(argsExpr)) {
        for (const argProp of argsExpr.properties) {
          if (!ts.isPropertyAssignment(argProp)) continue;
          const argName = propName(argProp.name);
          if (argName) args[argName] = readManifestTypeSpec(argProp.initializer);
        }
      }
      const returnsExpr = getObjProp(prop.initializer, "returns");
      const returns = returnsExpr ? readManifestTypeSpec(returnsExpr) : { type: "void" };
      manifestVerbs.push({ name, description, args, returns });
    }
    if (manifestVerbs.length === 0) continue;

    const hasScriptingProp = getObjProp(manifestObj, "scripting") !== null;
    const scriptingPath = join(appsDir, appId, "scripting.ts");
    const scriptingFile = hasScriptingProp && existsSync(scriptingPath) ? scriptingPath : null;
    if (scriptingFile) scriptingFiles.push(scriptingFile);

    rawApps.push({ appId, className, manifestVerbs, scriptingFile });
  }

  // A shipped Wrench app (`apps/<dir>/<dir>.wap`) declares its verbs in the
  // project: each of its app entries answers them through its program.
  for (const dir of appIds) {
    const wapPath = join(appsDir, dir, `${dir}.wap`);
    if (!existsSync(wapPath)) continue;
    const { app } = parseProject(readFileSync(wapPath, "utf8")).project;
    if (app.verbs.length === 0) continue;
    for (const entry of app.entries.filter((item) => item.kind === "app")) {
      if (rawApps.some((raw) => raw.appId === entry.id)) continue;
      rawApps.push({
        appId: entry.id,
        className: pascalCaseLabel(entry.label, entry.id),
        manifestVerbs: app.verbs.map((verb) => ({
          name: verb.name,
          description: verb.description,
          args: Object.fromEntries(
            verb.args.map((arg) => [
              arg.name,
              { type: arg.type, ...(arg.optional ? { optional: true } : {}) },
            ]),
          ),
          returns: { type: verb.returns },
        })),
        scriptingFile: null,
      });
    }
  }

  // Enforce the same class-name collision check as dictionary.ts.
  /** @type {Map<string, string>} */
  const claimed = new Map();
  for (const app of rawApps) {
    const prev = claimed.get(app.className);
    if (prev) {
      throw new Error(
        `[app-clients] scriptClass collision: "${prev}" and "${app.appId}" both produce "${app.className}".`,
      );
    }
    claimed.set(app.className, app.appId);
  }

  const scriptingTypes = inspectScriptingModules(root, scriptingFiles);

  /** @type {AppClientIR[]} */
  const clients = rawApps.map((app) => {
    const resolved = app.scriptingFile ? scriptingTypes.get(app.scriptingFile) : undefined;
    const verbs = app.manifestVerbs.map((v) => {
      const fromScripting = resolved?.get(v.name);
      if (fromScripting) {
        return {
          name: v.name,
          description: v.description,
          inputType: fromScripting.inputType,
          inputOptional: fromScripting.inputOptional,
          outputType: fromScripting.outputType,
        };
      }
      const entries = Object.entries(v.args);
      if (entries.length === 0) {
        return {
          name: v.name,
          description: v.description,
          inputType: null,
          inputOptional: true,
          outputType: manifestSpecToTs(v.returns, true),
        };
      }
      const fields = entries.map(([k, spec]) => {
        const key = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? k : JSON.stringify(k);
        return `${key}${spec.optional ? "?" : ""}: ${manifestSpecToTs(spec, false)}`;
      });
      return {
        name: v.name,
        description: v.description,
        inputType: `{ ${fields.join("; ")} }`,
        inputOptional: entries.every(([, spec]) => Boolean(spec.optional)),
        outputType: manifestSpecToTs(v.returns, true),
      };
    });
    return { appId: app.appId, className: app.className, verbs };
  });

  clients.sort((a, b) => a.className.localeCompare(b.className));
  return clients;
}

/** Emit TypeScript source for `sdk/system/scripting/clients.ts`.
 * @param {readonly AppClientIR[]} clients
 * @returns {string} */
export function emitAppClients(clients) {
  const needsJsonValue = clients.some((c) =>
    c.verbs.some(
      (v) =>
        (v.inputType !== null && v.inputType.includes("JsonValue")) ||
        v.outputType.includes("JsonValue"),
    ),
  );
  const lines = [
    "// GENERATED by scripts/build-app-clients.mjs. Do not edit:",
    "// change the app's manifest.ts, scripting.ts or .wap and run `bun run build:app-clients`.",
    "//",
    "// Typed cross-app RPC clients over `tell()` (`docs/app-isolation.md` §4).",
    "// Zero runtime or type-level imports of any `apps/*` module — callers stay",
    "// isolated behind the serializing, schema-validating dispatcher.",
    "",
  ];
  if (needsJsonValue) {
    lines.push('import type { JsonValue } from "../../std/json-value.ts";');
  }
  lines.push('import { tell, type TellOptions } from "./apps.ts";');
  lines.push("");

  for (const app of clients) {
    lines.push(`/** Typed cross-app client for \`${app.appId}\`. */`);
    lines.push(`export const ${app.className} = {`);
    for (const v of app.verbs) {
      if (v.description) {
        const clean = v.description.replaceAll("*/", "*\\/");
        lines.push(`  /** ${clean} */`);
      }
      const methodKey = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(v.name) ? v.name : JSON.stringify(v.name);
      const params =
        v.inputType === null
          ? "options?: TellOptions"
          : `args${v.inputOptional ? "?" : ""}: ${v.inputType}, options?: TellOptions`;
      const callArgs =
        v.inputType === null
          ? "undefined"
          : v.inputOptional
            ? "(args ?? {}) as JsonValue"
            : "args as JsonValue";
      if (v.outputType === "void") {
        lines.push(`  async ${methodKey}(${params}): Promise<void> {`);
        lines.push(
          `    await tell(${JSON.stringify(app.appId)}, ${JSON.stringify(v.name)}, ${callArgs}, options);`,
        );
        lines.push("  },");
      } else {
        lines.push(`  async ${methodKey}(${params}): Promise<${v.outputType}> {`);
        lines.push(
          `    return (await tell(${JSON.stringify(app.appId)}, ${JSON.stringify(v.name)}, ${callArgs}, options)) as ${v.outputType};`,
        );
        lines.push("  },");
      }
    }
    lines.push("} as const;");
    lines.push("");
  }

  return lines.join("\n");
}

/** Format generated source with the repo's oxfmt config.
 * @param {string} root
 * @param {string} source */
function formatSource(root, source) {
  const tmp = mkdtempSync(join(tmpdir(), "app-clients-gen-"));
  try {
    const file = join(tmp, OUT_REL);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source);
    const oxfmt = join(root, "node_modules/.bin/oxfmt");
    const run = spawnSync(
      existsSync(oxfmt) ? oxfmt : "oxfmt",
      ["--write", "--threads=1", "-c", join(root, ".oxfmtrc.json"), file],
      { encoding: "utf8" },
    );
    if (run.status !== 0) throw new Error(`oxfmt failed:\n${run.stdout}${run.stderr}`);
    return readFileSync(file, "utf8");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const check = args.includes("--check");
  const root = join(import.meta.dirname, "..");
  const clients = collectAppClients(root);
  const generated = formatSource(root, emitAppClients(clients));
  const outPath = join(root, OUT_REL);

  if (check) {
    const current = existsSync(outPath) ? readFileSync(outPath, "utf8") : null;
    if (current !== generated) {
      console.error(
        `✗ app clients gate: ${OUT_REL} is out of date. Run \`bun run build:app-clients\`.`,
      );
      process.exit(1);
    }
    const verbCount = clients.reduce((n, c) => n + c.verbs.length, 0);
    console.log(
      `✓ app clients gate: ${OUT_REL} matches (${String(clients.length)} apps, ${String(verbCount)} verbs).`,
    );
  } else {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, generated);
    const verbCount = clients.reduce((n, c) => n + c.verbs.length, 0);
    console.log(
      `app clients: ${String(clients.length)} apps, ${String(verbCount)} verbs → ${relative(root, outPath)}`,
    );
  }
}
