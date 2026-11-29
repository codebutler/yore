#!/usr/bin/env bun
// Mechanical #950 import migration. TypeScript locates tokens; text edits
// preserve comments and formatting outside the changed import declarations.
import ts from "typescript-api";
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, isAbsolute, relative, resolve } from "node:path";

/**
 * @typedef {{ start: number, end: number, replacement: string, before?: string, after?: string }} SourceEdit
 * @typedef {ts.ImportSpecifier | ts.ExportSpecifier} NamedBinding
 * @typedef {{ helpersOnly?: boolean, typedColorsOnly?: boolean, renameTypedColors?: boolean,
 * renameWidgetExports?: boolean, renameWidgetInternals?: boolean, renameKernelTerminology?: boolean,
 * renameReactiveHelpers?: boolean, routeLegacyWidgets?: boolean, renameMountApi?: boolean, write?: boolean }} MigrationOptions
 * @typedef {{ renameMap?: Map<string,string>, declarationPaths?: Map<string,string>, moduleRenames?: Map<string,string> | null,
 * tracked?: boolean, paths?: string[] | null, allowUnsupported?: boolean }} KernelOptions
 * @typedef {{ text: string, changes: SourceEdit[], unsupported: string[] }} MigrationOutput
 * @typedef {ts.ImportDeclaration & {importClause:ts.ImportClause}} BoundImport
 * @typedef {{statement: BoundImport, bindings: ts.NamedImports}} ToolkitImportRecord
 * @typedef {ToolkitImportRecord & {canonical: string}} DirectImportRecord
 */

/** @template K,V @param {Map<K,V>} map @param {K} key @returns {V} */
function requiredEntry(map, key) {
  const value = map.get(key);
  if (value === undefined) throw new MigrationError(`Missing migration entry: ${String(key)}`);
  return value;
}

const CORE_WIDGET_RENAMES = new Map([
  ["RWidget", "Widget"],
  ["RBox", "Box"],
  ["RWindow", "Window"],
  ["RSplitView", "SplitView"],
]);
const LEGACY_WIDGET_MODULES = new Map([
  ["Widget", "sdk/gui/internal/legacy/widget.ts"],
  ["Box", "sdk/gui/internal/legacy/box.ts"],
  ["Window", "sdk/gui/internal/legacy/window.ts"],
  ["SplitView", "sdk/gui/internal/legacy/split-view.ts"],
]);
const HELPER_ALIASES = new Map([
  ["rAccent", "accent"],
  ["rForeground", "fg"],
  ["rBackground", "background"],
  ["rWindow", "bgWindow"],
  ["rButton", "bgButton"],
  ["rInput", "input"],
  ["rRgb", "rgb"],
  ["rHex", "hex"],
  ["rTransparent", "transparent"],
  ["rSuccess", "success"],
  ["rWarning", "warning"],
  ["rDanger", "danger"],
  ["rInherit", "inherit"],
]);
const HELPER_COLLISION_ALIASES = new Map([
  ["rAccent", "accentColor"],
  ["rForeground", "foregroundColor"],
  ["rBackground", "backgroundColor"],
  ["rWindow", "windowColor"],
  ["rButton", "buttonColor"],
  ["rInput", "inputColor"],
  ["rRgb", "rgbColor"],
  ["rHex", "hexColor"],
  ["rTransparent", "transparentColor"],
  ["rSuccess", "successColor"],
  ["rWarning", "warningColor"],
  ["rDanger", "dangerColor"],
  ["rInherit", "inheritColor"],
]);
const TYPED_COLOR_RENAMES = new Map([
  ["rAccent", "accentColor"],
  ["rBackground", "backgroundColor"],
  ["rButton", "buttonColor"],
  ["rDanger", "dangerColor"],
  ["rForeground", "foregroundColor"],
  ["rHex", "hexColor"],
  ["rInherit", "inheritColor"],
  ["rInput", "inputColor"],
  ["rRgb", "rgbColor"],
  ["rSuccess", "successColor"],
  ["rTransparent", "transparentColor"],
  ["rWarning", "warningColor"],
  ["rWindow", "windowColor"],
]);
const INTERNAL_COLOR_RENAMES = new Map([...TYPED_COLOR_RENAMES, ["rShare", "shareColor"]]);
const REACTIVE_HELPER_RENAMES = new Map([
  ["bindRetained", "bindWidget"],
  ["retainedEach", "each"],
]);
const BIND_RETAINED_PATH = "sdk/gui/bind-retained.ts";
const EACH_PATH = "sdk/gui/each.ts";
export const KERNEL_TERMINOLOGY_RENAMES = new Map([
  ["RetainedLifecycle", "WidgetLifecycle"],
  ["RetainedEventPhase", "WidgetEventPhase"],
  ["RetainedEventHandler", "WidgetEventHandler"],
  ["RetainedNode", "WidgetNode"],
  ["RetainedKeyedChildren", "KeyedChildren"],
  ["RetainedRenderer", "WidgetRenderer"],
  ["RetainedSnapshot", "RenderSnapshot"],
  ["RetainedState", "WidgetState"],
  ["RetainedEvent", "WidgetEvent"],
  ["RetainedEventResponse", "WidgetEventResponse"],
  ["RetainedEventSink", "WidgetEventSink"],
  ["MountedTree", "MountedWidgetTree"],
  ["resetRetainedIdsForTest", "resetWidgetIdsForTest"],
  ["DomRetainedRenderer", "DomWidgetRenderer"],
  ["setRetainedGlyphProvider", "setWidgetGlyphProvider"],
]);
const KERNEL_DECLARATION_PATHS = new Map([
  ...[
    "RetainedLifecycle",
    "RetainedEventPhase",
    "RetainedEventHandler",
    "RetainedNode",
    "RetainedKeyedChildren",
    "MountedTree",
    "resetRetainedIdsForTest",
  ].map(/** @returns {[string,string]} */ (name) => [name, "sdk/gui/widget-kernel.ts"]),
  ...[
    "RetainedRenderer",
    "RetainedSnapshot",
    "RetainedState",
    "RetainedEvent",
    "RetainedEventResponse",
    "RetainedEventSink",
  ].map(/** @returns {[string,string]} */ (name) => [name, "sdk/platform/renderer/types.ts"]),
  ...["DomRetainedRenderer", "setRetainedGlyphProvider"].map(
    /** @returns {[string,string]} */ (name) => [name, "sdk/platform/renderer/dom/dom-renderer.ts"],
  ),
]);
const MOUNT_API_RENAMES = new Map([
  ["mountRetainedRoot", "mountWidgetRoot"],
  ["mountRetained", "mountWidget"],
  ["mountRetainedToDocumentBody", "mountWidgetToDocumentBody"],
  ["mountRetainedPreviewStamp", "mountWidgetPreviewStamp"],
  ["mountRetainedDesktopIconLabel", "mountWidgetDesktopIconLabel"],
  ["RetainedSelectionMarqueeMount", "SelectionMarqueeMount"],
  ["mountRetainedSelectionMarquee", "mountWidgetSelectionMarquee"],
]);
const MOUNT_API_DECLARATION_PATHS = new Map([
  ["mountRetainedRoot", "sdk/gui/toolkit.ts"],
  ["mountRetained", "sdk/gui/window-chrome.ts"],
  ["mountRetainedToDocumentBody", "sdk/platform/retained-portal.ts"],
  ["mountRetainedPreviewStamp", "sdk/platform/retained-preview-stamp.ts"],
  ["mountRetainedDesktopIconLabel", "sdk/platform/retained-desktop-icon.ts"],
  ["RetainedSelectionMarqueeMount", "sdk/platform/retained-selection-marquee.ts"],
  ["mountRetainedSelectionMarquee", "sdk/platform/retained-selection-marquee.ts"],
]);
const MOUNT_API_MODULE_RENAMES = new Map([
  ["sdk/gui/retained.ts", "sdk/gui/widget-kernel.ts"],
  ["sdk/platform/retained-portal.ts", "sdk/platform/widget-portal.ts"],
  ["sdk/platform/retained-preview-stamp.ts", "sdk/platform/renderer/dom/widget-preview-stamp.ts"],
  ["sdk/platform/retained-desktop-icon.ts", "sdk/platform/widget-desktop-icon.ts"],
  ["sdk/platform/retained-selection-marquee.ts", "sdk/platform/widget-selection-marquee.ts"],
]);
function currentMountApiDeclarationPaths() {
  return new Map(
    [...MOUNT_API_DECLARATION_PATHS].map(([name, path]) => [
      name,
      !existsSync(resolve(root, path)) && MOUNT_API_MODULE_RENAMES.has(path)
        ? (MOUNT_API_MODULE_RENAMES.get(path) ?? path)
        : path,
    ]),
  );
}
// The core aliases are excluded only from the generic/legacy migration modes;
// --rename-widget-exports uses WIDGET_EXPORT_RENAMES below to flip them.
const WIDGET_RENAME_EXCLUSIONS = new Set(["RWidget", "RBox", "RWindow", "RSplitView"]);
const TOOLKIT_SUFFIX = "sdk/gui/toolkit.ts";
const root = process.cwd();

function widgetExports() {
  /** @type {Map<string,Set<string>>} */
  const result = new Map();
  const directory = resolve(root, "sdk", "gui", "internal", "widgets");
  if (!existsSync(directory)) return result;
  for (const filename of readdirSync(directory).filter(
    /** @param {string} name */ (name) => name.endsWith(".ts"),
  )) {
    const file = ts.createSourceFile(
      resolve(directory, filename),
      readFileSync(resolve(directory, filename), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    /** @type {Set<string>} */
    const names = new Set();
    for (const statement of file.statements) {
      if (
        ts.isExportDeclaration(statement) &&
        statement.exportClause &&
        ts.isNamedExports(statement.exportClause)
      )
        for (const item of statement.exportClause.elements) {
          // In `export { Implementation as Public }`, `name` is the public
          // export. Keep the source name too: canonicalization validates
          // direct widget imports against the implementation re-export.
          names.add(item.name.text);
          if (item.propertyName) names.add(item.propertyName.text);
        }
      if (
        !(
          ts.canHaveModifiers(statement) &&
          ts
            .getModifiers(statement)
            ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
        )
      )
        continue;
      if (
        ts.isClassDeclaration(statement) ||
        ts.isFunctionDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement)
      ) {
        if (statement.name) names.add(statement.name.text);
      } else if (ts.isVariableStatement(statement))
        for (const item of statement.declarationList.declarations)
          if (ts.isIdentifier(item.name)) names.add(item.name.text);
    }
    result.set(filename, names);
  }
  return result;
}
const WIDGET_EXPORTS = widgetExports();

/** Resolves a relative module specifier written in `fromPath` to an absolute
 * on-disk path, or null when it is not a local relative specifier (a bare
 * package import) or the target file does not exist. */
/** @param {string} fromPath @param {string} specifierText */
function resolveRelativeSpecifier(fromPath, specifierText) {
  if (!specifierText.startsWith(".")) return null;
  const resolved = resolve(dirname(fromPath), specifierText.replace(/[?#].*$/, ""));
  return existsSync(resolved) ? resolved : null;
}

/** Every name importable from `path`, following `export * from "<local>"`
 * barrels (toolkit.ts's Bars/Status/Lists/Content group modules) so a name
 * only reachable through one of them is not missed. */
/** @param {string} path @param {Set<string>} visited @returns {Set<string>} */
function collectExportedNames(path, visited = new Set()) {
  /** @type {Set<string>} */
  const names = new Set();
  const real = resolve(path);
  if (visited.has(real) || !existsSync(real)) return names;
  visited.add(real);
  const file = ts.createSourceFile(real, readFileSync(real, "utf8"), ts.ScriptTarget.Latest, true);
  for (const statement of file.statements) {
    if (ts.isExportDeclaration(statement)) {
      if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const item of statement.exportClause.elements) {
          // Keep compatibility base implementation names so direct imports can
          // be canonicalized to their retained public aliases (RBox as Box).
          names.add(item.name.text);
          if (item.propertyName && WIDGET_RENAME_EXCLUSIONS.has(item.name.text))
            names.add(item.propertyName.text);
        }
      } else if (
        !statement.exportClause &&
        statement.moduleSpecifier &&
        ts.isStringLiteral(statement.moduleSpecifier)
      ) {
        const target = resolveRelativeSpecifier(real, statement.moduleSpecifier.text);
        if (target) for (const name of collectExportedNames(target, visited)) names.add(name);
      }
      continue;
    }
    if (
      !(
        ts.canHaveModifiers(statement) &&
        ts
          .getModifiers(statement)
          ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
      )
    )
      continue;
    if (
      ts.isClassDeclaration(statement) ||
      ts.isFunctionDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement)
    ) {
      if (statement.name) names.add(statement.name.text);
    } else if (ts.isVariableStatement(statement)) {
      for (const item of statement.declarationList.declarations)
        if (ts.isIdentifier(item.name)) names.add(item.name.text);
    }
  }
  return names;
}
function toolkitExports() {
  const path = resolve(root, "sdk/gui/toolkit.ts");
  if (!existsSync(path)) return new Set();
  return collectExportedNames(path);
}
const TOOLKIT_EXPORTS = toolkitExports();

/** Named-export items reachable from `path` whose defining module specifier
 * contains "widgets/", following `export * from "<local>"` barrels the same
 * way `collectExportedNames` does — so a widget class re-exported through a
 * group module (bars.ts, status.ts, lists.ts, content.ts, …) is found the
 * same as one toolkit.ts exports directly. */
/** @param {string} path @param {Set<string>} visited @returns {ts.ExportSpecifier[]} */
function widgetExportItems(path, visited = new Set()) {
  const real = resolve(path);
  if (visited.has(real) || !existsSync(real)) return [];
  visited.add(real);
  const file = ts.createSourceFile(real, readFileSync(real, "utf8"), ts.ScriptTarget.Latest, true);
  /** @type {ts.ExportSpecifier[]} */
  const items = [];
  for (const statement of file.statements) {
    if (
      !ts.isExportDeclaration(statement) ||
      !statement.moduleSpecifier ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    )
      continue;
    const specifierText = statement.moduleSpecifier.text;
    if (!statement.exportClause) {
      const target = resolveRelativeSpecifier(real, specifierText);
      if (target) items.push(...widgetExportItems(target, visited));
      continue;
    }
    if (!ts.isNamedExports(statement.exportClause)) continue;
    if (!/(?:^|\/)widgets\//.test(specifierText)) continue;
    items.push(...statement.exportClause.elements);
  }
  return items;
}

function widgetRenameMap() {
  /** @type {Map<string,string>} */
  const result = new Map();
  const path = resolve(root, "sdk/gui/toolkit.ts");
  if (!existsSync(path)) return result;
  for (const item of widgetExportItems(path)) {
    const sourceName = item.propertyName?.text;
    const publicName = item.name.text;
    const rawPublic = !sourceName && publicName.startsWith("R");
    const naturalRawPublic =
      !sourceName && /^[A-Z][A-Za-z0-9]*$/.test(publicName) && !publicName.startsWith("R");
    const exactAlias = sourceName && publicName === sourceName.slice(1);
    const naturalPublic =
      sourceName && /^[A-Z][A-Za-z0-9]*$/.test(sourceName) && publicName === sourceName;
    const name = rawPublic
      ? publicName
      : naturalRawPublic
        ? `R${publicName}`
        : exactAlias
          ? sourceName
          : naturalPublic
            ? `R${sourceName}`
            : null;
    if (!name || !name.startsWith("R") || name.length < 2) continue;
    if (WIDGET_RENAME_EXCLUSIONS.has(name)) continue;
    const replacement = name.slice(1);
    if (/^[A-Z]/.test(replacement)) result.set(name, replacement);
  }
  return result;
}
const WIDGET_RENAMES = widgetRenameMap();
const WIDGET_EXPORT_RENAMES = new Map([...WIDGET_RENAMES, ...CORE_WIDGET_RENAMES]);

/** @param {string[]} args */
export function parseArgs(args) {
  let write = false;
  let helpersOnly = false;
  let typedColorsOnly = false;
  let renameWidgetExports = false;
  let renameWidgetInternals = false;
  let renameKernelTerminology = false;
  let renameReactiveHelpers = false;
  let renameMountApi = false;
  let routeLegacyWidgets = false;
  /** @type {string[]} */
  const paths = [];
  for (const arg of args) {
    if (arg === "--write") write = true;
    else if (arg === "--helpers-only") helpersOnly = true;
    else if (arg === "--typed-colors-only" || arg === "--rename-typed-colors")
      typedColorsOnly = true;
    else if (arg === "--rename-widget-exports") renameWidgetExports = true;
    else if (arg === "--rename-widget-internals") renameWidgetInternals = true;
    else if (arg === "--rename-kernel-terminology") renameKernelTerminology = true;
    else if (arg === "--rename-reactive-helpers") renameReactiveHelpers = true;
    else if (arg === "--rename-mount-api") renameMountApi = true;
    else if (arg === "--route-legacy-widgets") routeLegacyWidgets = true;
    else if (arg === "--help" || arg === "-h")
      return {
        help: true,
        write,
        helpersOnly,
        typedColorsOnly,
        renameWidgetExports,
        renameWidgetInternals,
        renameKernelTerminology,
        renameReactiveHelpers,
        renameMountApi,
        routeLegacyWidgets,
        paths,
      };
    else if (arg.startsWith("-")) throw new Error(`unknown argument: ${arg}`);
    else paths.push(arg);
  }
  if (
    !paths.length &&
    !renameKernelTerminology &&
    !renameReactiveHelpers &&
    !renameMountApi &&
    !renameWidgetExports &&
    !routeLegacyWidgets
  )
    throw new Error("at least one .ts or .tsx path is required");
  if (helpersOnly && typedColorsOnly)
    throw new Error("--helpers-only and --typed-colors-only cannot be combined");
  if (renameWidgetExports && (helpersOnly || typedColorsOnly))
    throw new Error("--rename-widget-exports cannot be combined with another migration mode");
  if (renameWidgetInternals && (helpersOnly || typedColorsOnly || renameWidgetExports))
    throw new Error("--rename-widget-internals cannot be combined with another migration mode");
  if (
    renameKernelTerminology &&
    (helpersOnly ||
      typedColorsOnly ||
      renameWidgetExports ||
      renameWidgetInternals ||
      renameReactiveHelpers ||
      renameMountApi)
  )
    throw new Error("--rename-kernel-terminology cannot be combined with another migration mode");
  if (
    renameReactiveHelpers &&
    (helpersOnly ||
      typedColorsOnly ||
      renameWidgetExports ||
      renameWidgetInternals ||
      renameKernelTerminology ||
      renameMountApi)
  )
    throw new Error("--rename-reactive-helpers cannot be combined with another migration mode");
  if (
    renameMountApi &&
    (helpersOnly ||
      typedColorsOnly ||
      renameWidgetExports ||
      renameWidgetInternals ||
      renameKernelTerminology ||
      renameReactiveHelpers)
  )
    throw new Error("--rename-mount-api cannot be combined with another migration mode");
  if (
    routeLegacyWidgets &&
    (helpersOnly ||
      typedColorsOnly ||
      renameWidgetExports ||
      renameWidgetInternals ||
      renameKernelTerminology ||
      renameReactiveHelpers ||
      renameMountApi)
  )
    throw new Error("--route-legacy-widgets cannot be combined with another migration mode");
  return {
    help: false,
    write,
    helpersOnly,
    typedColorsOnly,
    renameWidgetExports,
    renameWidgetInternals,
    renameKernelTerminology,
    renameReactiveHelpers,
    renameMountApi,
    routeLegacyWidgets,
    paths,
  };
}
/** @param {string} path */
function isInsideRoot(path) {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel));
}
/** @param {string} input @param {boolean} allowJavaScript */
function resolveInputPath(input, allowJavaScript = false) {
  const path = resolve(root, input);
  if (!isInsideRoot(path)) throw new Error(`path is outside the repository: ${input}`);
  const extension = allowJavaScript ? /\.(?:ts|tsx|js|mjs)$/ : /\.(?:ts|tsx)$/;
  if (!extension.test(path))
    throw new Error(
      `path must end in ${allowJavaScript ? ".ts, .tsx, .js, or .mjs" : ".ts or .tsx"}: ${input}`,
    );
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`file not found: ${input}`);
  if (!isInsideRoot(realpathSync(path)))
    throw new Error(`path resolves outside the repository: ${input}`);
  return path;
}
/** @param {string} path */
function sourceKind(path) {
  return path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
}
/** @param {string} path */
function projectSourceKind(path) {
  if (path.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (path.endsWith(".js") || path.endsWith(".mjs")) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}
/** @param {string} value */
function isToolkitModule(value) {
  return value.endsWith(TOOLKIT_SUFFIX);
}
/** @param {string} sourcePath @param {string} value */
function isToolkitModuleFrom(sourcePath, value) {
  if (isToolkitModule(value)) return true;
  const modulePath = value.replace(/[?#].*$/, "");
  if (!modulePath.startsWith(".")) return false;
  return resolve(dirname(resolve(root, sourcePath)), modulePath) === resolve(root, TOOLKIT_SUFFIX);
}
/** @param {string} value */
function canonicalWidgetModule(value) {
  const match = /^(.*\/sdk\/gui)\/widgets\/[^/]+\.ts([?#].*)?$/.exec(value);
  return match ? `${String(match[1])}/toolkit.ts${match.at(2) ?? ""}` : null;
}
/** @param {string} imported */
function canonicalWidgetImportName(imported) {
  return WIDGET_EXPORT_RENAMES.get(imported) ?? imported;
}
/** @param {NamedBinding} element */
function importedText(element) {
  return (element.propertyName ?? element.name).text;
}
/** @param {NamedBinding} element */
function localText(element) {
  return element.name.text;
}
/** @param {ts.ImportSpecifier} element @param {ts.ImportDeclaration} statement */
function typeOnly(element, statement) {
  return statement.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword || element.isTypeOnly;
}
/** @param {string} imported */
function naturalAlias(imported) {
  return (
    HELPER_ALIASES.get(imported) ??
    (imported.startsWith("R") && imported.length > 1 && TOOLKIT_EXPORTS.has(imported.slice(1))
      ? imported.slice(1)
      : null)
  );
}
/** @param {ts.Node} statement @param {string} text */
function hasInlineComment(statement, text) {
  return /\/\/|\/\*/.test(text.slice(statement.getStart(), statement.end));
}
/** @param {string} imported @param {string} local @param {boolean} isType */
function key(imported, local, isType) {
  return `${imported}\u0000${local}\u0000${isType ? "type" : "value"}`;
}
class MigrationError extends Error {}

/** @param {NamedBinding} element @param {string} source @param {string | null | undefined} selectedAlias @param {boolean} renameTypedColor @param {string | null} importedOverride */
function semanticElement(
  element,
  source,
  selectedAlias,
  renameTypedColor = false,
  importedOverride = null,
) {
  const imported = importedText(element);
  const canonicalImported = importedOverride ?? imported;
  const publicName = renameTypedColor
    ? (TYPED_COLOR_RENAMES.get(imported) ?? imported)
    : canonicalImported;
  const alias = selectedAlias ?? naturalAlias(canonicalImported);
  if (element.propertyName && publicName !== imported) {
    if (localText(element) === publicName) return publicName;
    const importedNode = element.propertyName;
    const before = source.slice(importedNode.getStart(), importedNode.end);
    const replacement = ts.isStringLiteral(importedNode)
      ? `${String(before[0])}${publicName}${String(before[before.length - 1])}`
      : publicName;
    return replacement + source.slice(importedNode.end, element.end);
  }
  if (!alias || element.propertyName) return source.slice(element.getStart(), element.end);
  if (publicName === alias) return publicName;
  const raw = source.slice(element.name.getStart(), element.name.end);
  const name = ts.isStringLiteral(element.name)
    ? `${String(raw[0])}${publicName}${String(raw[raw.length - 1])}`
    : publicName;
  return `${name} as ${alias}`;
}
/** @param {NamedBinding} element @param {string} source @param {string | null | undefined} selectedAlias @param {boolean} renameTypedColor @param {string | null} importedOverride */
function semanticName(
  element,
  source,
  selectedAlias,
  renameTypedColor = false,
  importedOverride = null,
) {
  const imported = importedText(element);
  const canonicalImported = importedOverride ?? imported;
  const publicName = renameTypedColor
    ? (TYPED_COLOR_RENAMES.get(imported) ?? imported)
    : canonicalImported;
  const alias = selectedAlias ?? naturalAlias(canonicalImported);
  if (element.propertyName && publicName !== imported) {
    if (localText(element) === publicName) return publicName;
    const importedNode = element.propertyName;
    const before = source.slice(importedNode.getStart(), importedNode.end);
    const replacement = ts.isStringLiteral(importedNode)
      ? `${String(before[0])}${publicName}${String(before[before.length - 1])}`
      : publicName;
    return replacement + source.slice(importedNode.end, element.end);
  }
  if (!alias || element.propertyName)
    return source.slice(element.name.getStart(), element.name.end);
  if (publicName === alias) return publicName;
  const raw = source.slice(element.name.getStart(), element.name.end);
  const name = ts.isStringLiteral(element.name)
    ? `${String(raw[0])}${publicName}${String(raw[raw.length - 1])}`
    : publicName;
  return `${name} as ${alias}`;
}
/** @param {NamedBinding} element @param {string} source @param {string | null | undefined} selectedAlias @param {string | null} importedOverride */
function canonicalElementChange(element, source, selectedAlias, importedOverride = null) {
  const alias = selectedAlias ?? naturalAlias(importedOverride ?? importedText(element));
  if (element.propertyName || !alias) return null;
  const before = source.slice(element.name.getStart(), element.name.end);
  const replacement = semanticName(element, source, alias, false, importedOverride);
  return before === replacement
    ? null
    : {
        start: element.name.getStart(),
        end: element.name.end,
        replacement,
        before,
        after: replacement,
      };
}
/** @param {NamedBinding} element @param {string} source */
function typedColorChange(element, source) {
  const imported = importedText(element);
  const replacementName = TYPED_COLOR_RENAMES.get(imported);
  if (!replacementName) return null;
  const importedNode = element.propertyName ?? element.name;
  const before = source.slice(importedNode.getStart(), importedNode.end);
  const replacement = ts.isStringLiteral(importedNode)
    ? `${String(before[0])}${replacementName}${String(before[before.length - 1])}`
    : replacementName;
  if (element.propertyName && localText(element) === replacementName) {
    const raw = source.slice(element.getStart(), element.end);
    return {
      start: element.getStart(),
      end: element.end,
      replacement: replacementName,
      before: raw,
      after: replacementName,
    };
  }
  if (element.propertyName)
    return before === replacement
      ? null
      : {
          start: importedNode.getStart(),
          end: importedNode.end,
          replacement,
          before,
          after: replacement,
        };
  const local = localText(element);
  const raw = source.slice(element.getStart(), element.end);
  const leading = raw.slice(0, raw.indexOf(before));
  const next = `${replacementName} as ${local}`;
  return {
    start: element.getStart(),
    end: element.end,
    replacement: `${leading}${next}`,
    before: raw,
    after: `${leading}${next}`,
  };
}
/** @template {NamedBinding} T @param {string} source @param {readonly T[]} elements @param {(element: T) => string} mapper */
function editElements(source, elements, mapper) {
  return elements.flatMap((element) => {
    const before = source.slice(element.name.getStart(), element.name.end);
    const replacement = mapper(element);
    return before === replacement
      ? []
      : [
          {
            start: element.name.getStart(),
            end: element.name.end,
            replacement,
            before,
            after: replacement,
          },
        ];
  });
}
/** @param {string} source @param {SourceEdit[]} edits */
function applyEdits(source, edits) {
  return [...edits]
    .sort((a, b) => b.start - a.start)
    .reduce(
      (result, edit) => result.slice(0, edit.start) + edit.replacement + result.slice(edit.end),
      source,
    );
}
/** @param {string} source @param {number} start @param {number} end @param {SourceEdit[]} edits */
function applyRangeEdits(source, start, end, edits) {
  const range = source.slice(start, end);
  return applyEdits(
    range,
    edits.map((edit) => ({ ...edit, start: edit.start - start, end: edit.end - start })),
  );
}

/** @param {string} sourcePath @param {string} targetPath */
function moduleSpecifierFrom(sourcePath, targetPath) {
  let specifier = relative(
    dirname(resolve(root, sourcePath)),
    resolve(root, targetPath),
  ).replaceAll("\\", "/");
  if (!specifier.startsWith(".")) specifier = `./${specifier}`;
  return specifier;
}

/** Route only the four DOM-backed compatibility classes out of toolkit.ts.
 * Local bindings are deliberately preserved; this pass changes ownership,
 * not application vocabulary or behavior. */
/** @param {string} path @param {string} text */
export function routeLegacyWidgetImportsSource(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, sourceKind(path));
  /** @type {SourceEdit[]} */
  const edits = [];
  /** @type {string[]} */
  const unsupported = [];
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !statement.importClause) continue;
    if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (!isToolkitModuleFrom(path, statement.moduleSpecifier.text)) continue;
    const bindings = statement.importClause.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    const legacy = bindings.elements.filter((element) =>
      LEGACY_WIDGET_MODULES.has(importedText(element)),
    );
    if (!legacy.length) continue;
    const statementText = text.slice(statement.getStart(), statement.end);
    if (/\/\/|\/\*/.test(statementText)) {
      unsupported.push(
        `${path}: commented legacy toolkit import cannot be safely split mechanically`,
      );
      continue;
    }
    if (statement.importClause.name || statement.attributes) {
      unsupported.push(`${path}: decorated legacy toolkit import cannot be safely split`);
      continue;
    }
    const remaining = bindings.elements.filter((element) => !legacy.includes(element));
    const quote = text[statement.moduleSpecifier.getStart()] || '"';
    const importKeyword =
      statement.importClause.phaseModifier === ts.SyntaxKind.TypeKeyword ? "import type" : "import";
    const routed = legacy.map((element) => {
      const imported = importedText(element);
      const target = moduleSpecifierFrom(path, requiredEntry(LEGACY_WIDGET_MODULES, imported));
      return `${importKeyword} { ${text.slice(element.getStart(), element.end)} } from ${quote}${target}${quote};`;
    });
    const replacement = remaining.length
      ? `${importKeyword} { ${remaining.map((element) => text.slice(element.getStart(), element.end)).join(", ")} } from ${text.slice(statement.moduleSpecifier.getStart(), statement.moduleSpecifier.end)};\n${routed.join("\n")}`
      : routed.join("\n");
    edits.push({
      start: statement.getStart(),
      end: statement.end,
      replacement,
      before: statementText,
      after: replacement,
    });
  }
  return { text: applyEdits(text, edits), changes: edits, unsupported };
}
/** @param {NamedBinding} element @param {string} source @param {Map<string, string>} renameMap */
function widgetImportChange(element, source, renameMap = WIDGET_RENAMES) {
  const imported = importedText(element);
  const replacementName = renameMap.get(imported);
  if (!replacementName) return null;
  const importedNode = element.propertyName ?? element.name;
  const prefix = source.slice(element.getStart(), importedNode.getStart());
  const beforeImported = source.slice(importedNode.getStart(), importedNode.end);
  const importedReplacement = ts.isStringLiteral(importedNode)
    ? `${String(beforeImported[0])}${replacementName}${String(beforeImported[beforeImported.length - 1])}`
    : replacementName;
  const local = localText(element);
  const next =
    (CORE_WIDGET_RENAMES.has(imported) && local === imported) || local === replacementName
      ? `${prefix}${importedReplacement}`
      : `${prefix}${importedReplacement} as ${local}`;
  const before = source.slice(element.getStart(), element.end);
  return before === next
    ? null
    : { start: element.getStart(), end: element.end, replacement: next, before, after: next };
}

/** @param {string} path @param {string} source @param {ts.SourceFile} sourceFile @param {ts.ImportSpecifier[]} imports */
function coreBindingReferenceChanges(path, source, sourceFile, imports) {
  const candidates = imports.filter((element) => {
    const imported = importedText(element);
    return (
      CORE_WIDGET_RENAMES.has(imported) && !element.propertyName && localText(element) === imported
    );
  });
  if (!candidates.length) return [];
  const language = createLanguageService(path, source);
  const program = language.service.getProgram();
  if (!program) throw new MigrationError(`cannot create TypeScript program for ${path}`);
  const checker = program.getTypeChecker();

  /** @type {SourceEdit[]} */
  const edits = [];
  for (const element of candidates) {
    const imported = importedText(element);
    const target = CORE_WIDGET_RENAMES.get(imported);
    if (!target) continue;
    const programSource = program.getSourceFile(language.fileName);
    /** @type {{node: ts.Node | null}} */
    const found = { node: null };
    /** @param {ts.Node} candidate */
    const findNode = (candidate) => {
      if (found.node) return;
      if (candidate.getStart() === element.name.getStart() && candidate.end === element.name.end)
        found.node = candidate;
      ts.forEachChild(candidate, findNode);
    };
    if (programSource) findNode(programSource);
    if (!found.node)
      throw new MigrationError(`cannot rename ${imported} in ${path}: unresolved binding`);
    const symbol = checker.getSymbolAtLocation(found.node);
    const collision = checker
      .getSymbolsInScope(
        found.node,
        ts.SymbolFlags.Value | ts.SymbolFlags.Type | ts.SymbolFlags.Namespace,
      )
      .find((candidate) => candidate.name === target && candidate !== symbol);
    if (collision)
      throw new MigrationError(
        `cannot rename ${imported} in ${path}: local binding ${target} collides`,
      );
    for (const location of language.service.findRenameLocations(
      language.fileName,
      found.node.getStart(),
      false,
      false,
      { providePrefixAndSuffixTextForRename: false },
    ) ?? []) {
      const locationPath = resolve(location.fileName);
      if (locationPath !== language.fileName) continue;
      const start = location.textSpan.start;
      const end = start + location.textSpan.length;
      if (
        sourceFile.statements.some(
          (statement) =>
            ts.isImportDeclaration(statement) &&
            start >= statement.getStart() &&
            end <= statement.end,
        )
      )
        continue;
      edits.push({
        start,
        end,
        replacement: target,
        before: source.slice(start, end),
        after: target,
      });
    }
  }
  return edits;
}
/** @param {ts.Node | undefined} node @param {string} sourcePath */
function isToolkitDynamicImport(node, sourcePath) {
  if (!node) return false;
  const expression = ts.isAwaitExpression(node) ? node.expression : node;
  return (
    ts.isCallExpression(expression) &&
    expression.expression.kind === ts.SyntaxKind.ImportKeyword &&
    expression.arguments.length === 1 &&
    ts.isStringLiteral(expression.arguments[0]) &&
    isToolkitModuleFrom(sourcePath, expression.arguments[0].text)
  );
}
/** @param {ts.BindingElement} element */
function bindingPropertyText(element) {
  const property = element.propertyName ?? element.name;
  return ts.isIdentifier(property) || ts.isStringLiteral(property) ? property.text : null;
}
/** @param {ts.BindingElement} element @param {string} source @param {Map<string,string>} renameMap */
function dynamicDestructureChange(element, source, renameMap = WIDGET_RENAMES) {
  const imported = bindingPropertyText(element);
  const replacementName = imported ? renameMap.get(imported) : null;
  if (!replacementName) return null;
  const local = ts.isIdentifier(element.name) ? element.name.text : null;
  if (!local) return null;
  const before = source.slice(element.getStart(), element.end);
  const property = element.propertyName;
  const suffix = source.slice(element.name.end, element.end);
  const next =
    property && local === replacementName
      ? `${replacementName}${suffix}`
      : property
        ? `${replacementName}: ${local}${suffix}`
        : `${replacementName}: ${local}${suffix}`;
  return before === next
    ? null
    : { start: element.getStart(), end: element.end, replacement: next, before, after: next };
}
/** @param {ts.SourceFile} sourceFile @param {string} source @param {string} sourcePath @param {string[]} unsupported @param {Map<string,string>} renameMap */
function widgetNamespaceChanges(
  sourceFile,
  source,
  sourcePath,
  unsupported,
  renameMap = WIDGET_RENAMES,
) {
  /** @type {SourceEdit[]} */
  const edits = [];
  /** @type {Set<string>} */
  const staticNamespaces = new Set();
  /** @type {Set<string>} */
  const dynamicNamespaces = new Set();
  /** @type {SourceEdit[]} */
  const dynamicDestructures = [];
  /** @param {ts.Node} node @param {ts.Node} property @param {string} replacement */
  const addPropertyChange = (node, property, replacement) => {
    const before = source.slice(property.getStart(), property.end);
    const next =
      ts.isStringLiteral(property) || ts.isNoSubstitutionTemplateLiteral(property)
        ? `${String(before[0] === "`" ? "`" : before[0])}${replacement}${String(before[before.length - 1])}`
        : replacement;
    if (before !== next)
      edits.push({
        start: property.getStart(),
        end: property.end,
        replacement: next,
        before,
        after: next,
      });
  };
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
      continue;
    if (!isToolkitModuleFrom(sourcePath, statement.moduleSpecifier.text)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) staticNamespaces.add(bindings.name.text);
  }
  /** @param {ts.Node} node */
  const visitBindings = (node) => {
    if (ts.isVariableDeclaration(node) && isToolkitDynamicImport(node.initializer, sourcePath)) {
      if (ts.isIdentifier(node.name)) dynamicNamespaces.add(node.name.text);
      else if (ts.isObjectBindingPattern(node.name))
        for (const element of node.name.elements) {
          if (!ts.isBindingElement(element) || element.dotDotDotToken) continue;
          const change = dynamicDestructureChange(element, source, renameMap);
          if (change) dynamicDestructures.push(change);
        }
    }
    ts.forEachChild(node, visitBindings);
  };
  visitBindings(sourceFile);
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const namespace = node.expression.text;
      if (
        (staticNamespaces.has(namespace) || dynamicNamespaces.has(namespace)) &&
        renameMap.has(node.name.text)
      )
        addPropertyChange(node, node.name, requiredEntry(renameMap, node.name.text));
    }
    if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const namespace = node.expression.text;
      if (!staticNamespaces.has(namespace) && !dynamicNamespaces.has(namespace)) {
        ts.forEachChild(node, visit);
        return;
      }
      const argument = node.argumentExpression;
      if (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument)) {
        const replacement = renameMap.get(argument.text);
        if (replacement) addPropertyChange(node, argument, replacement);
      } else if (staticNamespaces.has(namespace)) {
        unsupported.push(
          `${sourceFile.fileName}: computed toolkit namespace property on ${namespace} cannot be safely renamed`,
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  edits.push(...dynamicDestructures);
  return edits;
}
/** @param {ts.SourceFile} sourceFile @param {string} source */
function toolkitExportChanges(sourceFile, source) {
  /** @type {SourceEdit[]} */
  const edits = [];
  const naturalExports = new Set(TOOLKIT_EXPORTS);
  for (const statement of sourceFile.statements) {
    if (
      !ts.isExportDeclaration(statement) ||
      !statement.exportClause ||
      !ts.isNamedExports(statement.exportClause)
    )
      continue;
    const elements = statement.exportClause.elements;
    /** @type {Set<number>} */
    const removals = new Set();
    for (const element of elements) {
      const imported = element.propertyName?.text ?? element.name.text;
      if (element.propertyName && element.name.text !== imported) continue;
      const replacementName = WIDGET_RENAMES.get(imported);
      if (!replacementName) continue;
      if (naturalExports.has(replacementName)) {
        removals.add(elements.indexOf(element));
      } else {
        const before = source.slice(element.getStart(), element.end);
        const replacement = `${before} as ${replacementName}`;
        edits.push({
          start: element.getStart(),
          end: element.end,
          replacement,
          before,
          after: replacement,
        });
        naturalExports.add(replacementName);
      }
    }
    if (!removals.size) continue;
    if (removals.size === elements.length) {
      edits.push({
        start: statement.getStart(),
        end: statement.end,
        replacement: "",
        before: source.slice(statement.getStart(), statement.end),
        after: "",
      });
      continue;
    }
    for (let index = 0; index < elements.length; index++) {
      if (!removals.has(index) || (index > 0 && removals.has(index - 1))) continue;
      let endIndex = index;
      while (endIndex + 1 < elements.length && removals.has(endIndex + 1)) endIndex++;
      const next = elements.at(endIndex + 1);
      const previous = elements.at(index - 1);
      const start = elements[index].getStart();
      const end = next ? next.getStart() : elements[endIndex].end;
      const actualStart = next ? start : (previous?.end ?? start);
      edits.push({
        start: actualStart,
        end,
        replacement: "",
        before: source.slice(actualStart, end),
        after: "",
      });
    }
  }
  return edits;
}
/** @param {string} path @param {string} text */
function migrateWidgetSource(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, sourceKind(path));
  /** @type {SourceEdit[]} */
  const edits = [];
  /** @type {string[]} */
  const unsupported = [];
  const imports = source.statements.filter(
    /** @param {ts.Statement} statement @returns {statement is BoundImport} */
    (statement) => ts.isImportDeclaration(statement) && !!statement.importClause,
  );
  for (const statement of imports) {
    if (
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !isToolkitModuleFrom(path, statement.moduleSpecifier.text)
    )
      continue;
    const bindings = statement.importClause.namedBindings;
    if (bindings && ts.isNamedImports(bindings))
      for (const element of bindings.elements) {
        const change = widgetImportChange(element, text, WIDGET_EXPORT_RENAMES);
        if (change) edits.push(change);
      }
  }
  const coreImports = imports.flatMap((statement) => {
    if (
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !isToolkitModuleFrom(path, statement.moduleSpecifier.text)
    )
      return [];
    const bindings = statement.importClause.namedBindings;
    return bindings && ts.isNamedImports(bindings)
      ? bindings.elements.filter((element) => CORE_WIDGET_RENAMES.has(importedText(element)))
      : [];
  });
  edits.push(...coreBindingReferenceChanges(path, text, source, coreImports));
  edits.push(...widgetNamespaceChanges(source, text, path, unsupported, WIDGET_EXPORT_RENAMES));
  if (isToolkitModule(path)) edits.push(...toolkitExportChanges(source, text));
  return { text: applyEdits(text, edits), changes: edits, unsupported };
}
// Every LanguageService below compiles with the same settings and the same
// default lib. Without a shared registry each one re-parses ~10 MB of
// lib.*.d.ts: a test that builds eight small programs spent 3.0 s of its 3.6 s
// doing exactly that, and hit bun's 5 s default timeout on a busy machine.
// Sharing the registry is only safe if versions track content — several tests
// reuse a path (sdk/gui/toolkit.ts) with different fixture text — so in-memory
// sources are versioned by their text and on-disk files, which nothing here
// rewrites mid-process, stay at "0".
const documentRegistry = ts.createDocumentRegistry();
/** @type {Map<string, {text: string, version: string}>} */
const scriptVersions = new Map();
/** @param {string} path @param {string} text */
function scriptVersion(path, text) {
  const entry = scriptVersions.get(path);
  if (entry && entry.text === text) return entry.version;
  const version = String((entry ? Number(entry.version) : 0) + 1);
  scriptVersions.set(path, { text, version });
  return version;
}

/** @param {string} path @param {string} source */
function createLanguageService(path, source) {
  const fileName = resolve(root, path);
  /** @type {ts.LanguageServiceHost} */
  const host = {
    getCompilationSettings: () => ({
      target: ts.ScriptTarget.Latest,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowImportingTsExtensions: true,
      allowJs: true,
      allowSyntheticDefaultImports: true,
    }),
    getScriptFileNames: () => [fileName],
    getScriptVersion: (name) =>
      resolve(name) === fileName ? scriptVersion(fileName, source) : "0",
    getScriptSnapshot: (name) => {
      if (resolve(name) === fileName) return ts.ScriptSnapshot.fromString(source);
      if (!ts.sys.fileExists(name)) return undefined;
      return ts.ScriptSnapshot.fromString(ts.sys.readFile(name) ?? "");
    },
    getCurrentDirectory: () => root,
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    fileExists: (...args) => ts.sys.fileExists(...args),
    readFile: (...args) => ts.sys.readFile(...args),
    readDirectory: (...args) => ts.sys.readDirectory(...args),
  };
  return { fileName, service: ts.createLanguageService(host, documentRegistry) };
}
function sdkGuiFiles() {
  /** @type {string[]} */
  const result = [];
  /** @param {string} directory */
  const walk = (directory) => {
    for (const name of readdirSync(directory)) {
      const path = resolve(directory, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(?:ts|tsx)$/.test(name)) result.push(path);
    }
  };
  const directory = resolve(root, "sdk/gui");
  if (existsSync(directory)) walk(directory);
  return result.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
/** @param {string} path */
function isSdkGuiPath(path) {
  const rel = relative(root, resolve(root, path));
  return rel.startsWith("sdk/gui/") && /\.(?:ts|tsx)$/.test(rel);
}
/** @param {string} path */
function isWidgetSourcePath(path) {
  const rel = relative(root, resolve(root, path));
  return rel.startsWith("sdk/gui/internal/widgets/") && /\.(?:ts|tsx)$/.test(rel);
}
// Only in-memory fixture programs share the registry: a whole-project program
// would pin ~2800 parsed trees (and their text) for the life of the process.
/** @param {Map<string,string>} sources @param {{shareLib?: boolean, rootPaths?: string[] | null}} options */
function createProjectLanguageService(sources, { shareLib = false, rootPaths = null } = {}) {
  const fileNames = rootPaths ?? [...sources.keys()];
  /** @type {ts.LanguageServiceHost} */
  const host = {
    getCompilationSettings: () => ({
      target: ts.ScriptTarget.Latest,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowImportingTsExtensions: true,
      allowJs: true,
      allowSyntheticDefaultImports: true,
    }),
    getScriptFileNames: () => fileNames,
    getScriptVersion: (name) => {
      const path = resolve(name);
      return shareLib && sources.has(path)
        ? scriptVersion(path, requiredEntry(sources, path))
        : "0";
    },
    getScriptSnapshot: (name) => {
      const path = resolve(name);
      if (sources.has(path)) return ts.ScriptSnapshot.fromString(requiredEntry(sources, path));
      if (!ts.sys.fileExists(name)) return undefined;
      return ts.ScriptSnapshot.fromString(ts.sys.readFile(name) ?? "");
    },
    getCurrentDirectory: () => root,
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    fileExists: (name) => sources.has(resolve(name)) || ts.sys.fileExists(name),
    readFile: (name) => sources.get(resolve(name)) ?? ts.sys.readFile(name),
    readDirectory: (...args) => ts.sys.readDirectory(...args),
  };
  return ts.createLanguageService(host, shareLib ? documentRegistry : undefined);
}

function trackedProjectFiles() {
  try {
    const output = execFileSync(
      "git",
      [
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "-z",
        "--",
        "*.ts",
        "*.tsx",
        "*.js",
        "*.mjs",
      ],
      { cwd: root, encoding: "utf8" },
    );
    return output
      .split("\0")
      .filter(Boolean)
      .map((path) => resolve(root, path))
      .filter((path) => existsSync(path))
      .sort();
  } catch (error) {
    throw new MigrationError(
      `cannot enumerate tracked source files: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** @param {ts.Node} node */
function kernelDeclarationName(node) {
  if (
    ts.isClassDeclaration(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isEnumDeclaration(node)
  )
    return node.name && ts.isIdentifier(node.name) ? node.name : null;
  if (ts.isMethodDeclaration(node) || ts.isMethodSignature(node))
    return ts.isIdentifier(node.name) ? node.name : null;
  if (ts.isVariableDeclaration(node)) return ts.isIdentifier(node.name) ? node.name : null;
  return null;
}

/** @param {ts.SourceFile} sourceFile @param {Map<string,string>} renameMap */
function kernelIdentifierNodes(sourceFile, renameMap = KERNEL_TERMINOLOGY_RENAMES) {
  /** @type {ts.Identifier[]} */
  const nodes = [];
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (ts.isIdentifier(node) && renameMap.has(node.text)) nodes.push(node);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return nodes;
}

/** @param {ts.SourceFile} sourceFile @param {Map<string,string>} renameMap */
function kernelDeclarationNodes(sourceFile, renameMap = KERNEL_TERMINOLOGY_RENAMES) {
  /** @type {ts.Identifier[]} */
  const nodes = [];
  /** @param {ts.Node} node */
  const visit = (node) => {
    const name = kernelDeclarationName(node);
    if (name && renameMap.has(name.text)) nodes.push(name);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return nodes;
}

/** @param {ts.SourceFile} sourceFile @param {string} expectedName */
function hasKernelDeclaration(sourceFile, expectedName) {
  let found = false;
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (found) return;
    const name = kernelDeclarationName(node);
    if (name?.text === expectedName) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/** @param {string} path @param {number} start @param {number} end */
function kernelEditKey(path, start, end) {
  return `${path}\u0000${String(start)}\u0000${String(end)}`;
}

/** @param {string} path @param {string} source @param {ts.Node} literal @param {Map<string,string>} moduleRenames */
function mountModuleChange(path, source, literal, moduleRenames) {
  if (!ts.isStringLiteral(literal) || !/\.tsx?$/.test(path)) return null;
  const raw = literal.text;
  const clean = raw.replace(/[?#].*$/, "");
  if (!clean.startsWith(".")) return null;
  const target = moduleRenames.get(resolve(dirname(path), clean));
  if (!target) return null;
  let replacement = relative(dirname(path), target).replaceAll("\\", "/");
  if (clean.startsWith("./") && !replacement.startsWith(".")) replacement = `./${replacement}`;
  if (clean.startsWith("../") && !replacement.startsWith(".")) replacement = `./${replacement}`;
  replacement += raw.slice(clean.length);
  const quote = source[literal.getStart()] ?? '"';
  const next = `${quote}${replacement}${quote}`;
  const before = source.slice(literal.getStart(), literal.end);
  return before === next
    ? null
    : {
        start: literal.getStart(),
        end: literal.end,
        replacement: next,
        before,
        after: next,
      };
}

/** @param {Map<string,string>} overrides @param {{tracked?:boolean,paths?:string[] | null}} options */
function kernelTerminologySources(overrides = new Map(), { tracked = true, paths = null } = {}) {
  /** @type {Map<string,string>} */
  const sources = new Map();
  if (tracked)
    for (const path of trackedProjectFiles()) sources.set(path, readFileSync(path, "utf8"));
  for (const [path, text] of overrides) sources.set(resolve(root, path), text);
  if (paths) {
    const selected = new Set(paths.map((path) => resolve(root, path)));
    for (const path of selected)
      if (!sources.has(path)) throw new MigrationError(`path is not a tracked source: ${path}`);
  }
  return { sources, selected: paths ? new Set(paths.map((path) => resolve(root, path))) : null };
}

/** @param {Map<string,string>} moduleRenames */
function moduleSpecifierStems(moduleRenames) {
  /** @type {Set<string>} */
  const stems = new Set();
  for (const from of moduleRenames.keys()) {
    const base = from
      .replace(/\.tsx?$/, "")
      .split(/[\\/]/)
      .pop();
    if (base) stems.add(base);
  }
  return stems;
}

// A rename location is always a literal occurrence of the renamed
// identifier's text, and a rewritten relative import specifier always
// contains the moved module's basename. So any file that could possibly
// need an edit contains one of these substrings — a cheap text scan finds
// every candidate without parsing the ~2800 tracked files that can't
// possibly match. Building the TypeScript program with only this root set
// (instead of the whole tracked tree) is what turns a multi-second
// whole-project parse+bind into a handful of root files; the host still
// falls back to disk for anything a root file imports, so semantic
// resolution (declarations, findRenameLocations, alias checks) is
// unaffected.
/** @param {Map<string,string>} sources @param {Map<string,string>} overrides @param {{renameMap:Map<string,string>,declarationPaths:Map<string,string>,moduleRenames:Map<string,string> | null}} options */
function kernelTerminologyScanPaths(
  sources,
  overrides,
  { renameMap, declarationPaths, moduleRenames },
) {
  /** @type {Set<string>} */
  const scan = new Set();
  for (const path of overrides.keys()) scan.add(resolve(root, path));
  // A declaration path may name a file that no longer exists (a stale
  // MOUNT_API_DECLARATION_PATHS entry pointing past a since-removed module) —
  // only scan it if it is one of the sources actually on hand, exactly as the
  // unrestricted scan only ever parsed paths present in `sources`.
  for (const relPath of declarationPaths.values()) {
    const path = resolve(root, relPath);
    if (sources.has(path)) scan.add(path);
  }
  const needles = [...renameMap.keys()];
  const moduleStems = moduleRenames ? [...moduleSpecifierStems(moduleRenames)] : [];
  for (const [path, text] of sources) {
    if (scan.has(path)) continue;
    if (needles.some((needle) => text.includes(needle))) {
      scan.add(path);
      continue;
    }
    if (moduleStems.some((stem) => text.includes(stem))) scan.add(path);
  }
  return scan;
}

/** @param {Map<string,string>} overrides @param {KernelOptions} options */
export function migrateKernelTerminologySources(overrides = new Map(), options = {}) {
  const { allowUnsupported = false } = options;
  const renameMap = options.renameMap ?? KERNEL_TERMINOLOGY_RENAMES;
  const declarationPaths = options.declarationPaths ?? KERNEL_DECLARATION_PATHS;
  const moduleRenames = options.moduleRenames ?? null;
  const tracked = options.tracked !== false;
  const { sources, selected } = kernelTerminologySources(overrides, options);
  // Fixture mode (tracked: false) already hands in a small, hand-curated
  // source set — scan it in full. A tracked run reads the whole project, so
  // narrow the program's root files to the ones a match could possibly live
  // in (see kernelTerminologyScanPaths).
  const scanPaths = tracked
    ? kernelTerminologyScanPaths(sources, overrides, { renameMap, declarationPaths, moduleRenames })
    : new Set(sources.keys());
  const language = createProjectLanguageService(sources, {
    shareLib: !tracked,
    rootPaths: [...scanPaths],
  });
  const program = language.getProgram();
  if (!program) throw new MigrationError("cannot create TypeScript program for kernel terminology");
  const checker = program.getTypeChecker();
  // The language service already parses the scanned files. Reuse its trees;
  // only parse directly if the compiler omitted a source from the program.
  /** @type {Map<string,ts.SourceFile>} */
  const parsed = new Map();
  for (const path of scanPaths) {
    const text = requiredEntry(sources, path);

    parsed.set(
      path,
      program.getSourceFile(path) ??
        ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, projectSourceKind(path)),
    );
  }
  const declarations = [];
  /** @type {Map<ts.Symbol,{path:string,name:ts.Identifier}>} */
  const declarationSymbols = new Map();
  for (const [path, sourceFile] of parsed) {
    for (const name of kernelDeclarationNodes(sourceFile, renameMap)) {
      if (tracked && declarationPaths.get(name.text) !== relative(root, path)) continue;
      const symbol = checker.getSymbolAtLocation(name);
      if (!symbol)
        throw new MigrationError(
          `cannot rename ${name.text} in ${path}: unknown declaration shape`,
        );
      const existing = declarationSymbols.get(symbol);
      if (existing) continue;
      declarationSymbols.set(symbol, { path, name });
      declarations.push({ path, name, symbol });
    }
  }
  if (tracked) {
    const found = new Set(declarations.map((record) => record.name.text));
    for (const [name, path] of declarationPaths) {
      if (found.has(name)) continue;
      const sourceFile = parsed.get(resolve(root, path));
      const target = requiredEntry(renameMap, name);
      if (!sourceFile || !hasKernelDeclaration(sourceFile, target))
        throw new MigrationError(
          `cannot rename ${name}: neither it nor ${target} is declared in ${path}`,
        );
    }
  }

  /** @type {Map<string,SourceEdit[]>} */
  const editsByPath = new Map();
  /** @type {Map<string,string[]>} */
  const unsupportedByPath = new Map();
  /** @param {string} path @param {string} message */
  const addUnsupported = (path, message) =>
    unsupportedByPath.set(path, [...(unsupportedByPath.get(path) ?? []), message]);
  /** @param {string} path @param {SourceEdit} edit */
  const addEdit = (path, edit) => {
    const key = kernelEditKey(path, edit.start, edit.end);
    const prior = (editsByPath.get(path) ?? []).find(
      (candidate) => kernelEditKey(path, candidate.start, candidate.end) === key,
    );
    if (!prior) editsByPath.set(path, [...(editsByPath.get(path) ?? []), edit]);
  };
  for (const record of declarations) {
    const target = requiredEntry(renameMap, record.name.text);
    const fileName = resolve(record.path);
    const renameInfo = language.getRenameInfo(fileName, record.name.getStart(), {
      allowRenameOfImportPath: false,
    });
    if (!renameInfo.canRename) {
      if (allowUnsupported) {
        addUnsupported(record.path, `${record.path}: ${renameInfo.localizedErrorMessage}`);
        continue;
      }
      throw new MigrationError(
        `cannot rename ${record.name.text} in ${record.path}: ${renameInfo.localizedErrorMessage}`,
      );
    }
    const locations = language.findRenameLocations(fileName, record.name.getStart(), false, false, {
      providePrefixAndSuffixTextForRename: false,
    });
    if (!locations?.length) {
      if (allowUnsupported) {
        addUnsupported(record.path, `${record.path}: no references found for ${record.name.text}`);
        continue;
      }
      throw new MigrationError(
        `cannot rename ${record.name.text} in ${record.path}: no references found`,
      );
    }
    const scopeSymbols = checker.getSymbolsInScope(
      record.name,
      ts.SymbolFlags.Value | ts.SymbolFlags.Type | ts.SymbolFlags.Namespace,
    );
    const collision = scopeSymbols.find(
      (symbol) => symbol.name === target && symbol !== record.symbol,
    );
    const owner = record.name.parent.parent;
    const memberCollision =
      (ts.isClassDeclaration(owner) || ts.isInterfaceDeclaration(owner)) &&
      owner.members.some(
        (member) =>
          member.name &&
          ts.isIdentifier(member.name) &&
          member.name.text === target &&
          member.name !== record.name,
      );
    if (collision || memberCollision)
      throw new MigrationError(
        `cannot rename ${record.name.text} in ${record.path}: local binding ${target} collides`,
      );
    for (const location of locations) {
      const locationPath = resolve(location.fileName);
      if (!sources.has(locationPath)) {
        if (allowUnsupported) {
          addUnsupported(
            record.path,
            `${record.path}: reference outside tracked sources for ${record.name.text}`,
          );
          continue;
        }
        throw new MigrationError(
          `cannot rename ${record.name.text} in ${record.path}: reference outside tracked sources`,
        );
      }
      if (selected && !selected.has(locationPath)) {
        if (allowUnsupported) {
          addUnsupported(
            record.path,
            `${record.path}: reference outside requested scope (${relative(root, locationPath)})`,
          );
          continue;
        }
        throw new MigrationError(
          `cannot rename ${record.name.text} in ${record.path}: reference outside requested scope (${relative(root, locationPath)})`,
        );
      }
      const start = location.textSpan.start;
      const end = start + location.textSpan.length;
      const before = requiredEntry(sources, locationPath).slice(start, end);
      if (before !== record.name.text) {
        if (allowUnsupported) {
          addUnsupported(
            record.path,
            `${record.path}: unknown compiler rename shape at ${relative(root, locationPath)}`,
          );
          continue;
        }
        throw new MigrationError(
          `cannot rename ${record.name.text} in ${record.path}: unknown compiler rename shape at ${relative(root, locationPath)}`,
        );
      }
      addEdit(locationPath, { start, end, replacement: target, before, after: target });
    }
  }

  if (moduleRenames) {
    for (const [path, sourceFile] of parsed) {
      if (!/\.tsx?$/.test(path)) continue;
      const source = requiredEntry(sources, path);

      /** @param {ts.Node} literal */
      const addModuleEdit = (literal) => {
        const change = mountModuleChange(path, source, literal, moduleRenames);
        if (change) addEdit(path, change);
      };
      for (const statement of sourceFile.statements) {
        if (
          (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
          statement.moduleSpecifier &&
          ts.isStringLiteral(statement.moduleSpecifier)
        )
          addModuleEdit(statement.moduleSpecifier);
      }
      /** @param {ts.Node} node */
      const visit = (node) => {
        if (
          ts.isCallExpression(node) &&
          node.expression.kind === ts.SyntaxKind.ImportKeyword &&
          node.arguments.length === 1 &&
          ts.isStringLiteral(node.arguments[0])
        )
          addModuleEdit(node.arguments[0]);
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
    }
  }

  // Every matching identifier must belong to one of the compiler-resolved
  // symbols. This keeps property keys, arbitrary object shapes, and unresolved
  // imports from being silently changed by a text replacement.
  const allSpans = [...editsByPath].flatMap(([path, edits]) =>
    edits.map((edit) => ({ path, start: edit.start, end: edit.end })),
  );
  for (const [path, sourceFile] of parsed) {
    for (const node of kernelIdentifierNodes(sourceFile, renameMap)) {
      const covered = allSpans.some(
        (span) => span.path === path && node.getStart() >= span.start && node.end <= span.end,
      );
      if (!covered) {
        // Exact-name matches can belong to unrelated libraries (for example
        // CodeMirror's own MountedTree). In a real tracked project, ignore a
        // compiler-resolved symbol unless it aliases one of the anchored
        // renderer/kernel declarations above. Fixture mode remains strict.
        if (tracked) {
          const symbol = checker.getSymbolAtLocation(node);
          let resolved = symbol;
          if (resolved && resolved.flags & ts.SymbolFlags.Alias) {
            try {
              resolved = checker.getAliasedSymbol(resolved);
            } catch {}
          }
          if (resolved && !declarationSymbols.has(resolved)) continue;
        }
        if (allowUnsupported) {
          addUnsupported(path, `${path}: unknown or out-of-scope symbol shape for ${node.text}`);
          continue;
        }
        throw new MigrationError(
          `cannot rename ${node.text} in ${path}: unknown or out-of-scope symbol shape`,
        );
      }
    }
  }

  /** @type {Map<string,MigrationOutput>} */
  const results = new Map();
  for (const [path, source] of sources) {
    if (selected && !selected.has(path)) continue;
    const changes = editsByPath.get(path) ?? [];
    results.set(path, {
      text: applyEdits(source, changes),
      changes,
      unsupported: [...new Set(unsupportedByPath.get(path) ?? [])],
    });
  }
  return results;
}

/** @param {string} path @param {string} text */
function migrateKernelTerminologySource(path, text) {
  const results = migrateKernelTerminologySources(new Map([[resolve(root, path), text]]), {
    tracked: false,
  });
  return (
    results.get(resolve(root, path)) ?? {
      text,
      changes: [],
      unsupported: [],
    }
  );
}
/** @param {string} name */
function internalRenameName(name) {
  if (INTERNAL_COLOR_RENAMES.has(name)) return requiredEntry(INTERNAL_COLOR_RENAMES, name);
  if (/^R[A-Z][a-z]/.test(name)) return name.slice(1);
  return null;
}
/** @param {ts.Node} node */
function declarationName(node) {
  if (
    ts.isClassDeclaration(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isEnumDeclaration(node) ||
    ts.isVariableDeclaration(node)
  )
    return node.name && ts.isIdentifier(node.name) ? node.name : null;
  return null;
}
/** @param {ts.SourceFile} sourceFile */
function collectWidgetDeclarations(sourceFile) {
  /** @type {{node:ts.Node,name:ts.Identifier}[]} */
  const declarations = [];
  /** @param {ts.Node} node */
  const visit = (node) => {
    const name = declarationName(node);
    if (name && internalRenameName(name.text)) declarations.push({ node, name });
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return declarations;
}
/** @param {ts.SourceFile} sourceFile @param {Set<ts.Node>} excludedStatements */
function collectBindingNames(sourceFile, excludedStatements) {
  /** @type {Set<string>} */
  const names = new Set();
  /** @param {ts.Node | undefined} name */
  const add = (name) => {
    if (name && ts.isIdentifier(name)) names.add(name.text);
  };
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (excludedStatements.has(node)) return;
    if (ts.isImportSpecifier(node) || ts.isNamespaceImport(node) || ts.isImportClause(node))
      add(node.name);
    const name = declarationName(node);
    if (name) add(name);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return names;
}
/** @param {ts.Node} node @param {Map<string,string>} renameNames */
function redundantTypeAlias(node, renameNames) {
  if (!ts.isTypeAliasDeclaration(node) || !ts.isIdentifier(node.name)) return false;
  if (!ts.isTypeReferenceNode(node.type) || !ts.isIdentifier(node.type.typeName)) return false;
  return renameNames.get(node.type.typeName.text) === node.name.text;
}
/** @param {ts.SourceFile} sourceFile @param {string} source @param {string} path @param {Map<string,string>} renameNames */
function exportRewrite(sourceFile, source, path, renameNames) {
  /** @type {SourceEdit[]} */
  const edits = [];
  const ranges = [];
  for (const statement of sourceFile.statements) {
    if (!ts.isExportDeclaration(statement) || !statement.exportClause) continue;
    if (!ts.isNamedExports(statement.exportClause)) continue;
    for (const element of statement.exportClause.elements) {
      const sourceName = element.propertyName?.text ?? element.name.text;
      const replacementName = renameNames.get(sourceName);
      if (!replacementName) continue;
      const publicName = element.name.text;
      const compatibility = isToolkitModule(path) && WIDGET_RENAME_EXCLUSIONS.has(sourceName);
      const importedNode = element.propertyName ?? element.name;
      const prefix = source.slice(element.getStart(), importedNode.getStart());
      const sourceToken = source.slice(importedNode.getStart(), importedNode.end);
      const nextSource =
        ts.isStringLiteral(importedNode) || ts.isNoSubstitutionTemplateLiteral(importedNode)
          ? `${String(sourceToken[0])}${replacementName}${String(sourceToken[sourceToken.length - 1])}`
          : replacementName;
      const next = compatibility
        ? `${prefix}${nextSource} as ${sourceName}`
        : publicName === sourceName || publicName === replacementName
          ? `${prefix}${nextSource}`
          : `${prefix}${nextSource} as ${publicName}`;
      const before = source.slice(element.getStart(), element.end);
      if (before !== next) {
        edits.push({
          start: element.getStart(),
          end: element.end,
          replacement: next,
          before,
          after: next,
        });
        ranges.push({ start: element.getStart(), end: element.end });
      }
    }
  }
  return { edits, ranges };
}
/** @param {Map<string,string>} overrides */
export function migrateWidgetInternalsSources(overrides) {
  /** @type {Map<string,string>} */
  const sources = new Map();
  for (const path of sdkGuiFiles()) sources.set(path, readFileSync(path, "utf8"));
  for (const [path, text] of overrides) sources.set(resolve(root, path), text);
  /** @type {Map<string,ts.SourceFile>} */
  const parsed = new Map();
  for (const [path, text] of sources)
    parsed.set(
      path,
      ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, sourceKind(path)),
    );
  /** @type {Map<string,string>} */
  const renameNames = new Map();
  const declarations = [];
  /** @type {Map<string,Set<ts.Node>>} */
  const aliasStatements = new Map();
  for (const [path, sourceFile] of parsed) {
    if (!isWidgetSourcePath(path)) continue;
    /** @type {Set<ts.Node>} */
    const fileAliases = new Set();
    for (const statement of sourceFile.statements)
      if (redundantTypeAlias(statement, renameNames)) fileAliases.add(statement);
    aliasStatements.set(path, fileAliases);
    for (const record of collectWidgetDeclarations(sourceFile)) {
      const replacement = internalRenameName(record.name.text);
      if (replacement === null)
        throw new MigrationError(`Unknown internal declaration: ${record.name.text}`);
      renameNames.set(record.name.text, replacement);
      declarations.push({ path, sourceFile, ...record });
    }
  }
  // Alias detection depends on the complete declaration map, so run it again
  // after collecting symbols from every widget module.
  for (const [path, sourceFile] of parsed) {
    if (!isWidgetSourcePath(path)) continue;
    /** @type {Set<ts.Node>} */
    const aliases = new Set();
    for (const statement of sourceFile.statements)
      if (redundantTypeAlias(statement, renameNames)) aliases.add(statement);
    aliasStatements.set(path, aliases);
  }
  /** @type {Map<string,{start:number,end:number}[]>} */
  const exportRanges = new Map();
  /** @type {Map<string,SourceEdit[]>} */
  const editsByPath = new Map();
  /** @param {string} path @param {SourceEdit} edit */
  const addEdit = (path, edit) => editsByPath.set(path, [...(editsByPath.get(path) ?? []), edit]);
  for (const [path, sourceFile] of parsed) {
    const rewritten = exportRewrite(sourceFile, requiredEntry(sources, path), path, renameNames);
    exportRanges.set(path, rewritten.ranges);
    for (const edit of rewritten.edits) addEdit(path, edit);
    for (const statement of aliasStatements.get(path) ?? [])
      addEdit(path, {
        start: statement.getStart(),
        end: statement.end,
        replacement: "",
        before: requiredEntry(sources, path).slice(statement.getStart(), statement.end),
        after: "",
      });
  }
  // Every call reads the same ~180 sdk/gui sources, so the per-case tests
  // that each build one of these programs share the parsed trees (and the
  // lib) instead of re-parsing them; overrides are text-versioned, so a
  // fixture that reuses a path still gets a fresh tree.
  const language = createProjectLanguageService(sources, { shareLib: true });
  for (const record of declarations) {
    const fileName = resolve(record.path);
    const renameInfo = language.getRenameInfo(fileName, record.name.getStart(), {
      allowRenameOfImportPath: false,
    });
    if (!renameInfo.canRename)
      throw new MigrationError(
        `cannot rename ${record.name.text} in ${record.path}: ${renameInfo.localizedErrorMessage}`,
      );
    const locations = language.findRenameLocations(fileName, record.name.getStart(), false, false, {
      providePrefixAndSuffixTextForRename: false,
    });
    if (!locations?.length)
      throw new MigrationError(
        `cannot rename ${record.name.text} in ${record.path}: no references found`,
      );
    const target = internalRenameName(record.name.text);
    if (target === null)
      throw new MigrationError(`Unknown internal declaration: ${record.name.text}`);
    const excluded = aliasStatements.get(fileName) ?? new Set();
    const localNames = collectBindingNames(record.sourceFile, excluded);
    if (localNames.has(target) && target !== record.name.text)
      throw new MigrationError(
        `cannot rename ${record.name.text} in ${record.path}: local binding ${target} collides`,
      );
    const seen = new Set();
    for (const location of locations) {
      const locationPath = resolve(location.fileName);
      if (!sources.has(locationPath))
        throw new MigrationError(
          `cannot rename ${record.name.text} in ${record.path}: reference outside sdk/gui`,
        );
      const start = location.textSpan.start;
      const end = start + location.textSpan.length;
      if (
        (exportRanges.get(locationPath) ?? []).some(
          (range) => start >= range.start && end <= range.end,
        ) ||
        [...(aliasStatements.get(locationPath) ?? [])].some(
          (statement) => start >= statement.getStart() && end <= statement.end,
        )
      )
        continue;
      const key = `${locationPath}\u0000${String(start)}\u0000${String(end)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      addEdit(locationPath, {
        start,
        end,
        replacement: target,
        before: requiredEntry(sources, locationPath).slice(start, end),
        after: target,
      });
    }
  }
  /** @type {Map<string,MigrationOutput>} */
  const results = new Map();
  for (const [path, source] of sources) {
    const changes = editsByPath.get(path) ?? [];
    results.set(path, {
      text: applyEdits(source, changes),
      changes,
      unsupported: [],
    });
  }
  return results;
}
/** @param {string} path @param {string} text */
function migrateWidgetInternalsSource(path, text) {
  const results = migrateWidgetInternalsSources(new Map([[resolve(root, path), text]]));
  return (
    results.get(resolve(root, path)) ?? {
      text,
      changes: [],
      unsupported: [],
    }
  );
}
/** @param {string} path @param {string} source @param {ts.SourceFile} sourceFile @param {ts.ImportSpecifier} element @param {string} nextName @param {ReturnType<typeof createLanguageService>} language */
function renameBindingReferences(path, source, sourceFile, element, nextName, language) {
  if (!ts.isIdentifier(element.name) || element.name.text === nextName) return [];
  const { fileName, service } = language;
  const locations = service.findRenameLocations(fileName, element.name.getStart(), false, false, {
    providePrefixAndSuffixTextForRename: false,
  });
  return (locations ?? [])
    .filter((location) => resolve(location.fileName) === fileName)
    .filter((location) => {
      const start = location.textSpan.start;
      const end = start + location.textSpan.length;
      // Renaming an imported symbol can make the language service include
      // the property token of another specifier for that same export. Only
      // references to this local binding belong in the edit set; import
      // declarations are rebuilt separately below.
      if (
        sourceFile.statements.some(
          (statement) =>
            ts.isImportDeclaration(statement) &&
            start >= statement.getStart() &&
            end <= statement.end,
        )
      )
        return false;
      return !(start === element.name.getStart() && end === element.name.end);
    })
    .map((location) => {
      const start = location.textSpan.start;
      const end = start + location.textSpan.length;
      return {
        start,
        end,
        replacement: nextName,
        before: source.slice(start, end),
        after: nextName,
      };
    });
}
/** @param {ts.SourceFile} sourceFile @param {string} source @param {{binding:ts.NamespaceImport}[]} namespaceBindings @param {string[]} unsupported */
function namespaceColorChanges(sourceFile, source, namespaceBindings, unsupported) {
  /** @type {SourceEdit[]} */
  const edits = [];
  const namespaceNames = new Map(
    namespaceBindings.map(({ binding }) => [binding.name.text, binding.name]),
  );
  /** @type {Set<string>} */
  const shadowed = new Set();
  /** @param {ts.BindingName} name */
  const addBindingName = (name) => {
    if (ts.isIdentifier(name)) shadowed.add(name.text);
    else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name))
      for (const element of name.elements)
        if (ts.isBindingElement(element)) addBindingName(element.name);
  };
  /** @param {ts.Node} node */
  const collectShadowingDeclarations = (node) => {
    if (ts.isImportDeclaration(node)) return;
    if (
      ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isBindingElement(node) ||
      ts.isTypeParameterDeclaration(node)
    )
      addBindingName(node.name);
    else if (
      ts.isFunctionDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isEnumDeclaration(node)
    ) {
      if (node.name) shadowed.add(node.name.text);
    }
    ts.forEachChild(node, collectShadowingDeclarations);
  };
  collectShadowingDeclarations(sourceFile);
  /** @type {Set<string>} */
  const dynamicNamespaceNames = new Set();
  /** @param {ts.Node | undefined} node */
  const isToolkitDynamicImport = (node) => {
    if (!node) return false;
    const expression = ts.isAwaitExpression(node) ? node.expression : node;
    return (
      ts.isCallExpression(expression) &&
      expression.expression.kind === ts.SyntaxKind.ImportKeyword &&
      expression.arguments.length === 1 &&
      ts.isStringLiteral(expression.arguments[0]) &&
      isToolkitModule(expression.arguments[0].text)
    );
  };
  /** @param {ts.Node} node */
  const collectDynamicNamespaces = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      isToolkitDynamicImport(node.initializer)
    )
      dynamicNamespaceNames.add(node.name.text);
    ts.forEachChild(node, collectDynamicNamespaces);
  };
  collectDynamicNamespaces(sourceFile);
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const namespace = namespaceNames.get(node.expression.text);
      const dynamicNamespace = dynamicNamespaceNames.has(node.expression.text);
      const replacement = TYPED_COLOR_RENAMES.get(node.name.text);
      if (namespace && shadowed.has(node.expression.text)) {
        unsupported.push(
          `${sourceFile.fileName}: toolkit namespace ${node.expression.text} is shadowed; namespace properties were not renamed`,
        );
      } else if (dynamicNamespace && replacement) {
        unsupported.push(
          `${sourceFile.fileName}: dynamic toolkit namespace property ${node.name.text} cannot be safely renamed`,
        );
      } else if (namespace && replacement) {
        // A namespace import is module-scoped. If the same spelling is
        // declared elsewhere, a conservative migration avoids guessing which
        // binding a property access resolves to.
        const before = source.slice(node.name.getStart(), node.name.end);
        edits.push({
          start: node.name.getStart(),
          end: node.name.end,
          replacement,
          before,
          after: replacement,
        });
      }
    }
    if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const namespace = namespaceNames.get(node.expression.text);
      const dynamicNamespace = dynamicNamespaceNames.has(node.expression.text);
      if (namespace && shadowed.has(node.expression.text)) {
        unsupported.push(
          `${sourceFile.fileName}: toolkit namespace ${node.expression.text} is shadowed; namespace properties were not renamed`,
        );
      } else if (dynamicNamespace) {
        unsupported.push(
          `${sourceFile.fileName}: dynamic toolkit namespace property access on ${node.expression.text} cannot be safely renamed`,
        );
      } else if (namespace) {
        const argument = node.argumentExpression;
        if (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument)) {
          const replacement = TYPED_COLOR_RENAMES.get(argument.text);
          if (replacement) {
            const before = source.slice(argument.getStart(), argument.end);
            const quote = before[0] === "`" ? "`" : before[0];
            const next = `${String(quote)}${replacement}${String(quote)}`;
            edits.push({
              start: argument.getStart(),
              end: argument.end,
              replacement: next,
              before,
              after: next,
            });
          }
        } else {
          unsupported.push(
            `${sourceFile.fileName}: computed toolkit namespace property on ${node.expression.text} cannot be safely renamed`,
          );
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return edits;
}
/** @param {NamedBinding} element @param {ts.ImportDeclaration} statement @param {{renameTypedColors?:boolean}} options */
function checkExport(element, statement, { renameTypedColors = false } = {}) {
  const imported = importedText(element);
  const publicName = renameTypedColors ? (TYPED_COLOR_RENAMES.get(imported) ?? imported) : imported;
  if (!TOOLKIT_EXPORTS.has(publicName))
    throw new MigrationError(
      `cannot canonicalize ${imported} from ${ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : statement.moduleSpecifier.getText()}: it is not exported by sdk/gui/toolkit.ts`,
    );
}

/** @param {string} sourcePath @param {string} module */
function reactiveModuleKind(sourcePath, module) {
  if (isToolkitModuleFrom(sourcePath, module)) return "toolkit";
  const clean = module.replace(/[?#].*$/, "");
  if (!clean.startsWith(".")) return null;
  const resolved = resolve(dirname(resolve(root, sourcePath)), clean);
  if (resolved === resolve(root, BIND_RETAINED_PATH)) return "bind";
  if (resolved === resolve(root, EACH_PATH)) return "each";
  return null;
}

/** @param {string} source @param {ts.Node} element */
function reactiveElementHasComment(source, element) {
  return /\/\/|\/\*/.test(source.slice(element.getStart(), element.end));
}

/** @param {{language:ts.LanguageService,checker:ts.TypeChecker,sources:Map<string,string>,path:string,node:ts.Identifier,target:string,label:string,addEdit:(path:string,edit:SourceEdit)=>void,allowCollision?:boolean,skipLocation?:(path:string,start:number,end:number)=>boolean | undefined}} options */
function reactiveRenameSymbol({
  language,
  checker,
  sources,
  path,
  node,
  target,
  label,
  addEdit,
  allowCollision = false,
  skipLocation,
}) {
  const fileName = resolve(path);
  const program = language.getProgram();
  const sourceFile = program?.getSourceFile(fileName);
  /** @type {{node: ts.Identifier | null}} */
  const found = { node: null };
  if (sourceFile) {
    /** @param {ts.Node} candidate */
    const findNode = (candidate) => {
      if (found.node) return;
      if (
        ts.isIdentifier(candidate) &&
        candidate.getStart() === node.getStart() &&
        candidate.end === node.end &&
        candidate.text === node.text
      ) {
        found.node = candidate;
        return;
      }
      ts.forEachChild(candidate, findNode);
    };
    findNode(sourceFile);
  }
  const symbol = found.node ? checker.getSymbolAtLocation(found.node) : null;
  if (!symbol || !found.node)
    throw new MigrationError(`cannot rename ${label} in ${path}: unresolved compiler symbol`);
  const collision = checker
    .getSymbolsInScope(
      found.node,
      ts.SymbolFlags.Value | ts.SymbolFlags.Type | ts.SymbolFlags.Namespace,
    )
    .find((candidate) => candidate.name === target && candidate !== symbol);
  if (collision && !allowCollision)
    throw new MigrationError(`cannot rename ${label} in ${path}: local binding ${target} collides`);
  const renameInfo = language.getRenameInfo(fileName, found.node.getStart(), {
    allowRenameOfImportPath: false,
  });
  if (!renameInfo.canRename)
    throw new MigrationError(
      `cannot rename ${label} in ${path}: ${renameInfo.localizedErrorMessage}`,
    );
  const locations = language.findRenameLocations(fileName, found.node.getStart(), false, false, {
    providePrefixAndSuffixTextForRename: false,
  });
  if (!locations?.length)
    throw new MigrationError(`cannot rename ${label} in ${path}: no references found`);
  for (const location of locations) {
    const locationPath = resolve(location.fileName);
    // The caller deliberately supplies the migration scope. TypeScript may
    // still discover an imported declaration from the checkout (for example
    // toolkit.ts while testing a fixture); those references are left for a
    // later explicitly-scoped invocation rather than causing a fixture-only
    // migration to edit production files.
    if (!sources.has(locationPath)) continue;
    const start = location.textSpan.start;
    const end = start + location.textSpan.length;
    if (skipLocation?.(locationPath, start, end)) continue;
    const before = requiredEntry(sources, locationPath).slice(start, end);
    if (before !== node.text)
      throw new MigrationError(`cannot rename ${label} in ${path}: unknown compiler rename shape`);
    addEdit(locationPath, { start, end, replacement: target, before, after: target });
  }
}

/** @param {Map<string,string>} overrides */
export function migrateReactiveHelpersSources(overrides = new Map()) {
  /** @type {Map<string,string>} */
  const sources = new Map();
  for (const [path, text] of overrides) sources.set(resolve(root, path), text);
  if (!sources.size) throw new MigrationError("at least one source path is required");
  /** @type {Map<string,ts.SourceFile>} */
  const parsed = new Map();
  for (const [path, text] of sources)
    parsed.set(
      path,
      ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, projectSourceKind(path)),
    );
  const language = createProjectLanguageService(sources, { shareLib: true });
  const program = language.getProgram();
  if (!program) throw new MigrationError("cannot create TypeScript program for reactive helpers");
  const checker = program.getTypeChecker();
  // Keep the source files parsed from `sources`: the language service may
  // resolve a same-path checkout file while constructing its program, but all
  // edit spans must refer to the caller-provided text.
  /** @type {Map<string,SourceEdit[]>} */
  const editsByPath = new Map();
  /** @param {string} path @param {SourceEdit} edit */
  const addEdit = (path, edit) => {
    const edits = editsByPath.get(path) ?? [];
    const duplicate = edits.find(
      (candidate) => candidate.start === edit.start && candidate.end === edit.end,
    );
    if (duplicate) {
      if (duplicate.replacement !== edit.replacement)
        throw new MigrationError(`overlapping reactive helper edits in ${relative(root, path)}`);
      return;
    }
    const overlaps = edits.filter(
      (candidate) => candidate.start < edit.end && edit.start < candidate.end,
    );
    for (const candidate of overlaps) {
      // A whole specifier rewrite contains the compiler's smaller property
      // edit. Any non-contained overlap means two transformations disagree.
      if (candidate.start >= edit.start && candidate.end <= edit.end) {
        edits.splice(edits.indexOf(candidate), 1);
      } else if (!(edit.start >= candidate.start && edit.end <= candidate.end)) {
        throw new MigrationError(`overlapping reactive helper edits in ${relative(root, path)}`);
      }
    }
    edits.push(edit);
    editsByPath.set(path, edits);
  };
  /** @type {Set<ts.ImportSpecifier>} */
  const duplicateToolkitElements = new Set();
  for (const [path, sourceFile] of parsed) {
    const seen = new Set();
    for (const statement of sourceFile.statements) {
      if (!ts.isImportDeclaration(statement) || !statement.importClause) continue;
      if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
      if (!isToolkitModuleFrom(path, statement.moduleSpecifier.text)) continue;
      const bindings = statement.importClause.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const element of bindings.elements) {
        const imported = importedText(element);
        const finalImported = REACTIVE_HELPER_RENAMES.get(imported) ?? imported;
        if (finalImported !== "bindWidget" && finalImported !== "each") continue;
        const local = element.propertyName
          ? localText(element)
          : (REACTIVE_HELPER_RENAMES.get(imported) ?? localText(element));
        const bindingKey = `${finalImported}\u0000${local}\u0000${
          statement.importClause.phaseModifier === ts.SyntaxKind.TypeKeyword || element.isTypeOnly
            ? "type"
            : "value"
        }`;
        if (seen.has(bindingKey)) duplicateToolkitElements.add(element);
        else seen.add(bindingKey);
      }
    }
  }

  const bindPath = resolve(root, BIND_RETAINED_PATH);
  const bindSource = parsed.get(bindPath);
  let bindDeclaration = null;
  if (bindSource)
    for (const statement of bindSource.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === "bindRetained") {
        bindDeclaration = statement.name;
        break;
      }
      if (ts.isVariableStatement(statement)) {
        const declaration = statement.declarationList.declarations.find(
          (item) => ts.isIdentifier(item.name) && item.name.text === "bindRetained",
        );
        if (declaration && ts.isIdentifier(declaration.name)) {
          bindDeclaration = declaration.name;
          break;
        }
      }
    }
  if (bindDeclaration)
    reactiveRenameSymbol({
      language,
      checker,
      sources,
      path: bindPath,
      node: bindDeclaration,
      target: "bindWidget",
      label: "bindRetained",
      addEdit,
      skipLocation: (locationPath, start, end) =>
        isToolkitModule(locationPath) &&
        parsed
          .get(locationPath)
          ?.statements.some(
            (statement) =>
              ts.isExportDeclaration(statement) &&
              start >= statement.getStart() &&
              end <= statement.end,
          ),
    });

  for (const [path, sourceFile] of parsed) {
    const source = requiredEntry(sources, path);

    const imports = sourceFile.statements.filter(
      /** @param {ts.Statement} statement @returns {statement is BoundImport} */
      (statement) => ts.isImportDeclaration(statement) && !!statement.importClause,
    );
    for (const statement of imports) {
      if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
      const module = statement.moduleSpecifier.text;
      const kind = reactiveModuleKind(path, module);
      const bindings = statement.importClause.namedBindings;
      if (!kind) {
        if (isToolkitModuleFrom(path, module) && bindings && ts.isNamespaceImport(bindings)) {
          const namespace = bindings.name.text;
          /** @param {ts.Node} node */
          const visit = (node) => {
            if (
              (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
              ts.isIdentifier(node.expression) &&
              node.expression.text === namespace
            ) {
              const name = ts.isPropertyAccessExpression(node)
                ? node.name.text
                : ts.isStringLiteral(node.argumentExpression)
                  ? node.argumentExpression.text
                  : "";
              if (REACTIVE_HELPER_RENAMES.has(name))
                throw new MigrationError(
                  `cannot rename reactive helper namespace property in ${path}: unsupported form`,
                );
            }
            ts.forEachChild(node, visit);
          };
          visit(sourceFile);
        }
        continue;
      }
      if (!bindings || !ts.isNamedImports(bindings)) {
        if (bindings && ts.isNamespaceImport(bindings)) {
          const namespace = bindings.name.text;
          /** @param {ts.Node} node */
          const visit = (node) => {
            if (
              (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
              ts.isIdentifier(node.expression) &&
              node.expression.text === namespace
            ) {
              const name = ts.isPropertyAccessExpression(node)
                ? node.name.text
                : ts.isStringLiteral(node.argumentExpression)
                  ? node.argumentExpression.text
                  : "";
              if (REACTIVE_HELPER_RENAMES.has(name))
                throw new MigrationError(
                  `cannot rename reactive helper namespace property in ${path}: unsupported form`,
                );
            }
            ts.forEachChild(node, visit);
          };
          visit(sourceFile);
          continue;
        }
        if (kind !== "toolkit")
          throw new MigrationError(`cannot migrate ${module}: only named imports are supported`);
        continue;
      }
      for (const element of bindings.elements) {
        const imported = importedText(element);
        const local = localText(element);
        if (kind === "bind" && imported === "bindRetained") {
          if (!bindDeclaration)
            throw new MigrationError(
              `cannot migrate bindRetained in ${path}: sdk/gui/bind-retained.ts must be in the requested scope`,
            );
          if (local === "bindWidget") {
            if (reactiveElementHasComment(source, element))
              throw new MigrationError(
                `cannot migrate bindRetained in ${path}: unsupported commented alias`,
              );
            addEdit(path, {
              start: element.getStart(),
              end: element.end,
              replacement: "bindWidget",
              before: source.slice(element.getStart(), element.end),
              after: "bindWidget",
            });
          }
          continue;
        }
        if (kind === "each" && imported === "each" && local === "retainedEach") {
          if (reactiveElementHasComment(source, element))
            throw new MigrationError(
              `cannot migrate retainedEach in ${path}: unsupported commented alias`,
            );
          reactiveRenameSymbol({
            language,
            checker,
            sources,
            path,
            node: element.name,
            target: "each",
            label: "retainedEach",
            addEdit,
            skipLocation: (locationPath, start, end) =>
              (locationPath === path && start >= statement.getStart() && end <= statement.end) ||
              (isToolkitModule(locationPath) &&
                parsed
                  .get(locationPath)
                  ?.statements.some(
                    (candidate) =>
                      ts.isExportDeclaration(candidate) &&
                      start >= candidate.getStart() &&
                      end <= candidate.end,
                  )),
          });
          addEdit(path, {
            start: element.getStart(),
            end: element.end,
            replacement: "each",
            before: source.slice(element.getStart(), element.end),
            after: "each",
          });
          continue;
        }
        if (kind === "toolkit" && REACTIVE_HELPER_RENAMES.has(imported)) {
          const target = requiredEntry(REACTIVE_HELPER_RENAMES, imported);
          if (reactiveElementHasComment(source, element))
            throw new MigrationError(
              `cannot migrate ${imported} in ${path}: unsupported commented alias`,
            );
          if (local === imported)
            reactiveRenameSymbol({
              language,
              checker,
              sources,
              path,
              node: element.name,
              target,
              label: imported,
              addEdit,
              allowCollision: duplicateToolkitElements.has(element),
              skipLocation: (locationPath, start, end) =>
                (locationPath === path && start >= statement.getStart() && end <= statement.end) ||
                (isToolkitModule(locationPath) &&
                  parsed
                    .get(locationPath)
                    ?.statements.some(
                      (candidate) =>
                        ts.isExportDeclaration(candidate) &&
                        start >= candidate.getStart() &&
                        end <= candidate.end,
                    )),
            });
          const replacement =
            local === target || local === imported ? target : `${target} as ${local}`;
          addEdit(path, {
            start: element.getStart(),
            end: element.end,
            replacement,
            before: source.slice(element.getStart(), element.end),
            after: replacement,
          });
        }
      }
    }
    // Export declarations are handled syntax-first: this also covers a
    // source-relative toolkit fixture whose path is not rooted at sdk/gui.
    if (!path.endsWith(TOOLKIT_SUFFIX) && path !== bindPath) continue;
    for (const statement of sourceFile.statements) {
      if (!ts.isExportDeclaration(statement) || !statement.exportClause) continue;
      if (!ts.isNamedExports(statement.exportClause))
        throw new MigrationError(
          `cannot migrate reactive helper re-export in ${path}: unsupported form`,
        );
      for (const element of statement.exportClause.elements) {
        if (source.slice(element.getStart(), element.end).includes("each as retainedEach"))
          continue;
        const imported = importedText(element);
        const local = localText(element);
        let target =
          imported === "bindRetained"
            ? "bindWidget"
            : imported === "each" && element.name.text === "retainedEach"
              ? "each"
              : imported === "retainedEach"
                ? "each"
                : null;
        if (!target && source.slice(element.getStart(), element.end).includes("retainedEach"))
          target = "each";
        if (!target) continue;
        if (reactiveElementHasComment(source, element))
          throw new MigrationError(
            `cannot migrate reactive helper re-export in ${path}: unsupported comment`,
          );
        const replacement =
          local === target || local === imported ? target : `${target} as ${local}`;
        addEdit(path, {
          start: element.getStart(),
          end: element.end,
          replacement,
          before: source.slice(element.getStart(), element.end),
          after: replacement,
        });
      }
      // Some TypeScript versions expose export aliases with the source and
      // public names reversed. Keep the natural each alias deterministic.
      const statementText = source.slice(statement.getStart(), statement.end);
      const eachAlias = /each\s+as\s+retainedEach/.exec(statementText);
      if (eachAlias) {
        const start = statement.getStart() + eachAlias.index;
        addEdit(path, {
          start,
          end: start + eachAlias[0].length,
          replacement: "each",
          before: eachAlias[0],
          after: "each",
        });
      }
    }
  }
  // A transitional import can coexist with its final spelling during the
  // rollout (and can occur in two separate toolkit imports). Once both bind
  // to the same final local, retain the first specifier only.
  for (const [path, sourceFile] of parsed) {
    const source = requiredEntry(sources, path);

    const seen = new Set();
    for (const statement of sourceFile.statements) {
      if (!ts.isImportDeclaration(statement) || !statement.importClause) continue;
      if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
      if (!isToolkitModuleFrom(path, statement.moduleSpecifier.text)) continue;
      const bindings = statement.importClause.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      const elements = bindings.elements;
      for (let index = 0; index < elements.length; index++) {
        const element = elements[index];
        const imported = importedText(element);
        const finalImported = REACTIVE_HELPER_RENAMES.get(imported) ?? imported;
        if (finalImported !== "bindWidget" && finalImported !== "each") continue;
        const local = element.propertyName
          ? localText(element)
          : (REACTIVE_HELPER_RENAMES.get(imported) ?? localText(element));
        const bindingKey = `${finalImported}\u0000${local}\u0000${
          statement.importClause.phaseModifier === ts.SyntaxKind.TypeKeyword || element.isTypeOnly
            ? "type"
            : "value"
        }`;
        if (!seen.has(bindingKey)) {
          seen.add(bindingKey);
          continue;
        }
        const trivia = source.slice(statement.getFullStart(), statement.getStart());
        if (elements.length === 1) {
          const start = /\/\/|\/\*/.test(trivia) ? statement.getStart() : statement.getFullStart();
          addEdit(path, {
            start,
            end: statement.end,
            replacement: "",
            before: source.slice(start, statement.end),
            after: "",
          });
        } else {
          const next = elements.at(index + 1);
          const previous = elements.at(index - 1);
          const start = next ? element.getStart() : (previous?.end ?? element.getStart());
          const end = next ? next.getStart() : element.end;
          addEdit(path, {
            start,
            end,
            replacement: "",
            before: source.slice(start, end),
            after: "",
          });
        }
        // Keep this in the same pass so a third duplicate is removed too.
      }
    }
  }
  /** @type {Map<string,MigrationOutput>} */
  const results = new Map();
  for (const [path, source] of sources) {
    const changes = editsByPath.get(path) ?? [];
    results.set(path, { text: applyEdits(source, changes), changes, unsupported: [] });
  }
  return results;
}

/** @param {string} path @param {string} text */
function migrateReactiveHelpersSource(path, text) {
  const results = migrateReactiveHelpersSources(new Map([[resolve(root, path), text]]));
  return results.get(resolve(root, path)) ?? { text, changes: [], unsupported: [] };
}

/** @param {string} path @param {string} text @param {MigrationOptions} options */
export function migrateSource(
  path,
  text,
  {
    helpersOnly = false,
    typedColorsOnly = false,
    renameTypedColors = false,
    renameWidgetExports = false,
    renameWidgetInternals = false,
    renameKernelTerminology = false,
    renameReactiveHelpers = false,
    routeLegacyWidgets = false,
  } = {},
) {
  if (renameWidgetExports) return migrateWidgetSource(path, text);
  if (renameWidgetInternals) return migrateWidgetInternalsSource(path, text);
  if (renameKernelTerminology) return migrateKernelTerminologySource(path, text);
  if (renameReactiveHelpers) return migrateReactiveHelpersSource(path, text);
  if (routeLegacyWidgets) return routeLegacyWidgetImportsSource(path, text);
  typedColorsOnly ||= renameTypedColors;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, sourceKind(path));
  const imports = source.statements.filter(
    /** @param {ts.Statement} statement @returns {statement is BoundImport} */
    (statement) => ts.isImportDeclaration(statement) && !!statement.importClause,
  );
  /** @type {Map<string,ToolkitImportRecord[]>} */
  const toolkit = new Map();
  /** @type {DirectImportRecord[]} */
  const widgets = [];
  /** @type {SourceEdit[]} */
  const edits = [];
  /** @type {SourceEdit[]} */
  const renameEdits = [];
  /** @type {string[]} */
  const unsupported = [];
  /** @type {Set<string>} */
  const declaredNames = new Set();
  /** @param {ts.BindingName} name */
  const addBindingName = (name) => {
    if (ts.isIdentifier(name)) declaredNames.add(name.text);
    else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name))
      for (const element of name.elements)
        if (ts.isBindingElement(element)) addBindingName(element.name);
  };
  /** @param {ts.Node} node */
  const collectDeclarations = (node) => {
    if (ts.isImportDeclaration(node)) return;
    if (
      ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isBindingElement(node) ||
      ts.isTypeParameterDeclaration(node)
    )
      addBindingName(node.name);
    else if (
      ts.isFunctionDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isEnumDeclaration(node)
    ) {
      if (node.name) declaredNames.add(node.name.text);
    }
    ts.forEachChild(node, collectDeclarations);
  };
  collectDeclarations(source);
  /** @param {string} imported */
  const aliasCandidate = (imported) =>
    typedColorsOnly
      ? null
      : helpersOnly
        ? (HELPER_ALIASES.get(imported) ?? null)
        : naturalAlias(imported);
  const reservedNames = new Set(declaredNames);
  for (const record of imports) {
    const bindings = record.importClause.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      if (element.propertyName || !aliasCandidate(importedText(element)))
        reservedNames.add(localText(element));
    }
  }
  /** @type {Map<ts.ImportSpecifier,string>} */
  const selectedAliases = new Map();
  for (const record of imports) {
    const bindings = record.importClause.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      if (element.propertyName) continue;
      const imported = importedText(element);
      const preferred = aliasCandidate(imported);
      if (!preferred) continue;
      const fallback = HELPER_COLLISION_ALIASES.get(imported);
      const selected = reservedNames.has(preferred) && fallback ? fallback : preferred;
      selectedAliases.set(element, selected);
      reservedNames.add(selected);
    }
  }
  /** @param {ts.ImportSpecifier} element */
  const aliasOf = (element) =>
    selectedAliases.get(element) ?? aliasCandidate(importedText(element));
  /** @type {ReturnType<typeof createLanguageService> | undefined} */
  let language;
  const getLanguage = () => (language ??= createLanguageService(path, text));
  for (const statement of imports) {
    if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const module = statement.moduleSpecifier.text;
    const bindings = statement.importClause.namedBindings;
    if (isToolkitModule(module)) {
      if (bindings && ts.isNamedImports(bindings)) {
        const k = `${module}\u0000${statement.importClause.phaseModifier === ts.SyntaxKind.TypeKeyword ? "type" : "value"}`;
        toolkit.set(k, [...(toolkit.get(k) ?? []), { statement, bindings }]);
      }
      continue;
    }
    const canonical = helpersOnly ? null : canonicalWidgetModule(module);
    if (!canonical) continue;
    if (!bindings || !ts.isNamedImports(bindings))
      throw new MigrationError(
        `cannot safely canonicalize ${module}: only named imports are supported`,
      );
    const filename = String(
      module
        .replace(/[?#].*$/, "")
        .split("/")
        .pop(),
    );
    const sourceExports = WIDGET_EXPORTS.get(filename);
    // An invalid direct import (for example `{ Box }` from box.ts, which only
    // exports RBox) is left alone. It was never a valid widget-module import.
    if (
      sourceExports &&
      bindings.elements.some((element) => !sourceExports.has(importedText(element)))
    )
      continue;
    for (const element of bindings.elements)
      checkExport(element, statement, { renameTypedColors: true });
    widgets.push({ statement, bindings, canonical });
  }

  // Validate all resulting locals before constructing edits.
  /** @type {Map<string,{imported:string,key:string,statement:ts.ImportDeclaration,element:ts.ImportSpecifier}[]>} */
  const locals = new Map();
  for (const record of imports) {
    const bindings = record.importClause.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      const imported = importedText(element);
      const module = ts.isStringLiteral(record.moduleSpecifier) ? record.moduleSpecifier.text : "";
      const directWidget = canonicalWidgetModule(module) && !isToolkitModule(module);
      const effective =
        isToolkitModule(module) && !helpersOnly && !typedColorsOnly
          ? canonicalWidgetImportName(imported)
          : directWidget
            ? canonicalWidgetImportName(imported)
            : imported;
      const local =
        isToolkitModule(module) && !element.propertyName
          ? (aliasOf(element) ?? localText(element))
          : localText(element);
      const item = {
        imported: effective,
        key: key(effective, local, typeOnly(element, record)),
        statement: record,
        element,
      };
      locals.set(local, [...(locals.get(local) ?? []), item]);
    }
  }
  // Existing canonical imports are normalized too. Validate the resulting
  // local names before rewriting them; an unrelated `Box` binding is a real
  // collision, not something this mechanical codemod should resolve.
  for (const record of imports) {
    if (
      !ts.isStringLiteral(record.moduleSpecifier) ||
      !isToolkitModule(record.moduleSpecifier.text)
    )
      continue;
    const bindings = record.importClause.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      if (element.propertyName) continue;
      const imported = importedText(element);
      const effective = canonicalWidgetImportName(imported);
      const local = aliasOf(element) ?? localText(element);
      if (local === localText(element)) continue;
      if (declaredNames.has(local))
        throw new MigrationError(
          `cannot normalize ${imported}: local binding ${local} collides with a declaration`,
        );
      for (const existing of locals.get(local) ?? []) {
        if (existing.element === element) continue;
        if (existing.key === key(effective, local, typeOnly(element, record))) continue;
        throw new MigrationError(
          `cannot normalize ${imported}: local binding ${local} collides with ${existing.imported}`,
        );
      }
      renameEdits.push(
        ...renameBindingReferences(path, text, source, element, local, getLanguage()),
      );
    }
  }
  /** @type {Map<string,{imported:string,local:string,key:string}>} */
  const targets = new Map();
  for (const record of widgets)
    for (const element of record.bindings.elements) {
      const imported = importedText(element);
      const canonicalImported = canonicalWidgetImportName(imported);
      const local = element.propertyName
        ? localText(element)
        : (aliasOf(element) ?? naturalAlias(canonicalImported) ?? localText(element));
      const wanted = {
        imported: canonicalImported,
        local,
        key: key(canonicalImported, local, typeOnly(element, record.statement)),
      };
      if (local !== localText(element) && declaredNames.has(local))
        throw new MigrationError(
          `cannot canonicalize ${imported}: local binding ${local} collides with a declaration`,
        );
      const prior = targets.get(local);
      if (prior && prior.key !== wanted.key)
        throw new MigrationError(
          `cannot canonicalize ${imported}: local binding ${local} collides with ${prior.imported}`,
        );
      targets.set(local, wanted);
      for (const existing of locals.get(local) ?? [])
        if (existing.statement !== record.statement) {
          if (existing.key !== wanted.key || hasInlineComment(record.statement, text))
            throw new MigrationError(
              `cannot canonicalize ${imported}: local binding ${local} collides with ${existing.imported}`,
            );
        }
      renameEdits.push(
        ...renameBindingReferences(path, text, source, element, local, getLanguage()),
      );
    }

  /** @type {Map<ToolkitImportRecord,DirectImportRecord[]>} */
  const merges = new Map();
  for (const record of widgets) {
    if (hasInlineComment(record.statement, text)) continue;
    const candidates =
      toolkit.get(
        `${record.canonical}\u0000${record.statement.importClause.phaseModifier === ts.SyntaxKind.TypeKeyword ? "type" : "value"}`,
      ) ?? [];
    if (candidates[0]) merges.set(candidates[0], [...(merges.get(candidates[0]) ?? []), record]);
  }
  const mergedIntoToolkit = new Set([...merges.values()].flat().map((record) => record.statement));
  /** @type {Map<string,DirectImportRecord[]>} */
  const directGroups = new Map();
  for (const record of widgets) {
    if (mergedIntoToolkit.has(record.statement)) continue;
    const groupKey = `${record.canonical}\u0000${record.statement.importClause.phaseModifier === ts.SyntaxKind.TypeKeyword ? "type" : "value"}`;
    directGroups.set(groupKey, [...(directGroups.get(groupKey) ?? []), record]);
  }
  /** @type {Map<DirectImportRecord,DirectImportRecord[]>} */
  const directMerges = new Map();
  for (const records of directGroups.values()) {
    const clean = records.filter(({ statement }) => !hasInlineComment(statement, text));
    if (clean.length > 1) directMerges.set(clean[0], clean.slice(1));
  }
  for (const [target, records] of merges) {
    const { bindings } = target;
    const originalInterior = text.slice(bindings.getStart() + 1, bindings.end - 1);
    let interior = originalInterior;
    const oldEdits = bindings.elements.flatMap((element) => {
      const canonicalImported = canonicalWidgetImportName(importedText(element));
      const change = canonicalElementChange(
        element,
        text,
        aliasOf(element) ?? naturalAlias(canonicalImported),
        canonicalImported,
      );
      return change ? [change] : [];
    });
    interior = applyRangeEdits(text, bindings.getStart() + 1, bindings.end - 1, oldEdits);
    const trailing = interior.match(/\s*$/)?.[0] ?? "";
    const core = interior.slice(0, interior.length - trailing.length);
    const baseCore = core.replace(/,\s*$/, "");
    const join = baseCore.trim() ? (baseCore.includes("\n") ? ",\n  " : ", ") : "";
    const existingKeys = new Set(
      bindings.elements.map((element) => {
        const imported = importedText(element);
        const effective = canonicalWidgetImportName(imported);
        const local = element.propertyName
          ? localText(element)
          : (aliasOf(element) ?? naturalAlias(effective) ?? localText(element));
        return key(effective, local, typeOnly(element, target.statement));
      }),
    );
    /** @type {string[]} */
    const additions = [];
    for (const { bindings: incoming, statement: incomingStatement } of records)
      for (const element of incoming.elements) {
        const imported = importedText(element);
        const canonicalImported = canonicalWidgetImportName(imported);
        const local = element.propertyName
          ? localText(element)
          : (aliasOf(element) ?? naturalAlias(canonicalImported) ?? localText(element));
        const targetKey = key(canonicalImported, local, typeOnly(element, incomingStatement));
        if (existingKeys.has(targetKey)) continue;
        existingKeys.add(targetKey);
        additions.push(
          semanticElement(
            element,
            text,
            aliasOf(element) ?? naturalAlias(canonicalImported),
            true,
            canonicalImported,
          ),
        );
      }
    const replacement = additions.length
      ? baseCore + join + additions.join(baseCore.includes("\n") ? ",\n  " : ", ") + trailing
      : interior;
    if (replacement !== originalInterior)
      edits.push({
        start: bindings.getStart() + 1,
        end: bindings.end - 1,
        replacement,
        before: originalInterior,
        after: replacement,
      });
    for (const record of records) {
      const trivia = text.slice(record.statement.getFullStart(), record.statement.getStart());
      const start = /\/\/|\/\*/.test(trivia)
        ? record.statement.getStart()
        : record.statement.getFullStart();
      edits.push({
        start,
        end: record.statement.end,
        replacement: "",
        before: text.slice(start, record.statement.end),
        after: "",
      });
    }
  }
  for (const [target, records] of directMerges) {
    const { statement, bindings } = target;
    const originalInterior = text.slice(bindings.getStart() + 1, bindings.end - 1);
    const targetEdits = bindings.elements.flatMap((element) => {
      const canonicalImported = canonicalWidgetImportName(importedText(element));
      const change = canonicalElementChange(
        element,
        text,
        aliasOf(element) ?? naturalAlias(canonicalImported),
        canonicalImported,
      );
      return change ? [change] : [];
    });
    const interior = applyRangeEdits(text, bindings.getStart() + 1, bindings.end - 1, targetEdits);
    const trailing = interior.match(/\s*$/)?.[0] ?? "";
    const core = interior.slice(0, interior.length - trailing.length);
    const baseCore = core.replace(/,\s*$/, "");
    const existingKeys = new Set(
      bindings.elements.map((element) => {
        const imported = importedText(element);
        const effective = canonicalWidgetImportName(imported);
        const local = element.propertyName
          ? localText(element)
          : (aliasOf(element) ?? naturalAlias(effective) ?? localText(element));
        return key(effective, local, typeOnly(element, statement));
      }),
    );
    /** @type {string[]} */
    const additions = [];
    for (const { bindings: incoming, statement: incomingStatement } of records)
      for (const element of incoming.elements) {
        const imported = importedText(element);
        const canonicalImported = canonicalWidgetImportName(imported);
        const local = element.propertyName
          ? localText(element)
          : (aliasOf(element) ?? naturalAlias(canonicalImported) ?? localText(element));
        const targetKey = key(canonicalImported, local, typeOnly(element, incomingStatement));
        if (existingKeys.has(targetKey)) continue;
        existingKeys.add(targetKey);
        additions.push(
          semanticElement(
            element,
            text,
            aliasOf(element) ?? naturalAlias(canonicalImported),
            true,
            canonicalImported,
          ),
        );
      }
    const join = baseCore.trim() ? (baseCore.includes("\n") ? ",\n  " : ", ") : "";
    const replacement = additions.length
      ? baseCore + join + additions.join(baseCore.includes("\n") ? ",\n  " : ", ") + trailing
      : interior;
    if (replacement !== originalInterior)
      edits.push({
        start: bindings.getStart() + 1,
        end: bindings.end - 1,
        replacement,
        before: originalInterior,
        after: replacement,
      });
    const module = statement.moduleSpecifier;
    const beforeModule = text.slice(module.getStart(), module.end);
    const replacementModule = `${String(beforeModule[0])}${target.canonical}${String(beforeModule[beforeModule.length - 1])}`;
    if (beforeModule !== replacementModule)
      edits.push({
        start: module.getStart(),
        end: module.end,
        replacement: replacementModule,
        before: beforeModule,
        after: replacementModule,
      });
    for (const record of records) {
      const trivia = text.slice(record.statement.getFullStart(), record.statement.getStart());
      const start = /\/\/|\/\*/.test(trivia)
        ? record.statement.getStart()
        : record.statement.getFullStart();
      edits.push({
        start,
        end: record.statement.end,
        replacement: "",
        before: text.slice(start, record.statement.end),
        after: "",
      });
    }
  }
  const mergedWidgetStatements = new Set([
    ...mergedIntoToolkit,
    ...[...directMerges.keys()].map((record) => record.statement),
    ...[...directMerges.values()].flat().map((record) => record.statement),
  ]);
  for (const record of imports) {
    if (
      !ts.isStringLiteral(record.moduleSpecifier) ||
      !isToolkitModule(record.moduleSpecifier.text)
    )
      continue;
    if ([...merges.keys()].some((target) => target.statement === record)) continue;
    const bindings = record.importClause.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        const change = typedColorsOnly
          ? typedColorChange(element, text)
          : canonicalElementChange(element, text, aliasOf(element));
        if (change) edits.push(change);
      }
    }
  }
  for (const record of widgets) {
    if (mergedWidgetStatements.has(record.statement)) continue;
    edits.push(
      ...editElements(text, record.bindings.elements, (element) =>
        semanticName(
          element,
          text,
          aliasOf(element) ?? naturalAlias(canonicalWidgetImportName(importedText(element))),
          true,
          canonicalWidgetImportName(importedText(element)),
        ),
      ),
    );
    const node = record.statement.moduleSpecifier;
    const before = text.slice(node.getStart(), node.end);
    const replacement = `${String(before[0])}${record.canonical}${String(before[before.length - 1])}`;
    if (before !== replacement)
      edits.push({
        start: node.getStart(),
        end: node.end,
        replacement,
        before,
        after: replacement,
      });
  }
  const allEdits = [...edits, ...renameEdits];
  if (typedColorsOnly) {
    const namespaceBindings = imports.flatMap((statement) => {
      if (
        !ts.isStringLiteral(statement.moduleSpecifier) ||
        !isToolkitModule(statement.moduleSpecifier.text) ||
        statement.importClause.phaseModifier === ts.SyntaxKind.TypeKeyword
      )
        return [];
      const bindings = statement.importClause.namedBindings;
      return bindings && ts.isNamespaceImport(bindings) ? [{ statement, binding: bindings }] : [];
    });
    allEdits.push(...namespaceColorChanges(source, text, namespaceBindings, unsupported));
  }
  return {
    text: applyEdits(text, allEdits),
    changes: allEdits,
    unsupported: [...new Set(unsupported)],
  };
}

/** @param {string} path @param {string} before @param {string} after @param {SourceEdit[]} changes */
function displayDiff(path, before, after, changes) {
  if (before === after) return "";
  const lines = [`--- ${path}`, `+++ ${path}`];
  for (const change of [...changes].sort((a, b) => a.start - b.start)) {
    const line = before.slice(0, change.start).split(/\r?\n/).length;
    lines.push(
      `@@ line ${String(line)} @@`,
      `- ${String(change.before)}`,
      `+ ${String(change.after)}`,
    );
  }
  return lines.join("\n");
}
/** @param {string[]} inputs @param {MigrationOptions} options */
export function migrateFiles(
  inputs,
  {
    write = false,
    helpersOnly = false,
    typedColorsOnly = false,
    renameTypedColors = false,
    renameWidgetExports = false,
    renameWidgetInternals = false,
    renameKernelTerminology = false,
    renameReactiveHelpers = false,
    renameMountApi = false,
    routeLegacyWidgets = false,
  } = {},
) {
  typedColorsOnly ||= renameTypedColors;
  const files = inputs.map((input) =>
    resolveInputPath(
      input,
      renameKernelTerminology || renameReactiveHelpers || renameMountApi || routeLegacyWidgets,
    ),
  );
  if (renameKernelTerminology) {
    const selected = files.length ? files : null;
    const resultsByPath = migrateKernelTerminologySources(new Map(), {
      tracked: true,
      paths: selected,
      allowUnsupported: true,
    });
    const results = [];
    for (const [path, result] of resultsByPath) {
      if (!result.changes.length && !result.unsupported.length) continue;
      const before = readFileSync(path, "utf8");
      const relativePath = relative(root, path);
      results.push({
        path,
        relativePath,
        before,
        after: result.text,
        changes: result.changes,
        unsupported: result.unsupported,
        diff: displayDiff(relativePath, before, result.text, result.changes),
      });
    }
    if (write && results.some((result) => result.unsupported.length))
      throw new MigrationError(
        "--rename-kernel-terminology refused to write because unsupported references remain",
      );
    if (write) for (const result of results) writeFileSync(result.path, result.after);
    return results;
  }
  if (renameWidgetInternals) {
    if (files.some((path) => !isSdkGuiPath(path)))
      throw new MigrationError("--rename-widget-internals accepts only sdk/gui TypeScript files");
    const resultsByPath = migrateWidgetInternalsSources(new Map());
    const results = [];
    for (const [path, result] of resultsByPath) {
      if (!result.changes.length && !result.unsupported.length) continue;
      const before = readFileSync(path, "utf8");
      const relativePath = relative(root, path);
      results.push({
        path,
        relativePath,
        before,
        after: result.text,
        changes: result.changes,
        unsupported: result.unsupported,
        diff: displayDiff(relativePath, before, result.text, result.changes),
      });
      if (write) writeFileSync(path, result.text);
    }
    return results;
  }
  if (renameReactiveHelpers) {
    const selectedFiles = files.length ? files : trackedProjectFiles();
    const sources = new Map(selectedFiles.map((path) => [path, readFileSync(path, "utf8")]));
    const resultsByPath = migrateReactiveHelpersSources(sources);
    const results = [];
    for (const [path, result] of resultsByPath) {
      if (!result.changes.length && !result.unsupported.length) continue;
      const before = requiredEntry(sources, path);
      const relativePath = relative(root, path);
      results.push({
        path,
        relativePath,
        before,
        after: result.text,
        changes: result.changes,
        unsupported: result.unsupported,
        diff: displayDiff(relativePath, before, result.text, result.changes),
      });
      if (write) writeFileSync(path, result.text);
    }
    return results;
  }
  if (renameMountApi) {
    const selected = files.length ? files : null;
    const movedSources = new Map(
      [...MOUNT_API_MODULE_RENAMES.values()]
        .map((path) => resolve(root, path))
        .filter((path) => existsSync(path))
        .map((path) => [path, readFileSync(path, "utf8")]),
    );
    const resultsByPath = migrateKernelTerminologySources(movedSources, {
      tracked: true,
      paths: selected,
      allowUnsupported: true,
      renameMap: MOUNT_API_RENAMES,
      declarationPaths: currentMountApiDeclarationPaths(),
      moduleRenames: new Map(
        [...MOUNT_API_MODULE_RENAMES].map(([from, to]) => [resolve(root, from), resolve(root, to)]),
      ),
    });
    const results = [];
    for (const [path, result] of resultsByPath) {
      if (!result.changes.length && !result.unsupported.length) continue;
      const before = readFileSync(path, "utf8");
      const relativePath = relative(root, path);
      results.push({
        path,
        relativePath,
        before,
        after: result.text,
        changes: result.changes,
        unsupported: result.unsupported,
        diff: displayDiff(relativePath, before, result.text, result.changes),
      });
    }
    if (write && results.some((result) => result.unsupported.length))
      throw new MigrationError(
        "--rename-mount-api refused to write because unsupported references remain",
      );
    if (write) for (const result of results) writeFileSync(result.path, result.after);
    return results;
  }
  if (routeLegacyWidgets) {
    const selectedFiles = files.length ? files : trackedProjectFiles();
    const results = [];
    for (const path of selectedFiles) {
      const before = readFileSync(path, "utf8");
      const result = routeLegacyWidgetImportsSource(path, before);
      if (!result.changes.length && !result.unsupported.length) continue;
      const relativePath = relative(root, path);
      results.push({
        path,
        relativePath,
        before,
        after: result.text,
        changes: result.changes,
        unsupported: result.unsupported,
        diff: displayDiff(relativePath, before, result.text, result.changes),
      });
    }
    if (write && results.some((result) => result.unsupported.length))
      throw new MigrationError(
        "--route-legacy-widgets refused to write because unsupported imports remain",
      );
    if (write) for (const result of results) writeFileSync(result.path, result.after);
    return results;
  }
  if (renameWidgetExports) {
    const selectedFiles = files.length ? files : trackedProjectFiles();
    const results = [];
    for (const path of selectedFiles) {
      const before = readFileSync(path, "utf8");
      const result = migrateWidgetSource(path, before);
      if (!result.changes.length && !result.unsupported.length) continue;
      const relativePath = relative(root, path);
      results.push({
        path,
        relativePath,
        before,
        after: result.text,
        changes: result.changes,
        unsupported: result.unsupported,
        diff: displayDiff(relativePath, before, result.text, result.changes),
      });
      if (write) writeFileSync(path, result.text);
    }
    return results;
  }
  const results = [];
  for (const path of files) {
    const before = readFileSync(path, "utf8");
    const result = migrateSource(path, before, {
      helpersOnly,
      typedColorsOnly,
      renameWidgetExports,
      renameReactiveHelpers,
      routeLegacyWidgets,
    });
    if (!result.changes.length && !result.unsupported.length) continue;
    const relativePath = relative(root, path);
    results.push({
      path,
      relativePath,
      before,
      after: result.text,
      changes: result.changes,
      unsupported: result.unsupported,
      diff: displayDiff(relativePath, before, result.text, result.changes),
    });
    if (write) writeFileSync(path, result.text);
  }
  return results;
}
function usage() {
  return [
    "Usage: bun scripts/migrate-toolkit-class-imports.mjs [--write] [--helpers-only|--typed-colors-only|--rename-widget-exports|--rename-widget-internals|--rename-kernel-terminology|--rename-reactive-helpers|--rename-mount-api|--route-legacy-widgets] [<file.ts|file.tsx|file.js|file.mjs>...]",
    "",
    "Canonicalizes named imports from sdk/gui/internal/widgets/*.ts to sdk/gui/toolkit.ts, normalizes unaliased R*/r* bindings, and migrates legacy toolkit names. --typed-colors-only renames public r* color imports/properties to semantic *Color names while preserving local bindings. --rename-widget-exports renames public toolkit R* imports/properties to natural names, preserving locals; the four legacy class collisions remain unchanged. --rename-widget-internals uses TypeScript symbol renames across the sdk/gui TypeScript tree (pass sdk/gui paths) and preserves the four toolkit compatibility aliases. --rename-kernel-terminology uses compiler-aware exact-symbol renames across tracked .ts/.tsx/.js/.mjs sources; with no paths it plans the full tracked source scope. --rename-reactive-helpers uses compiler-aware exact-symbol renames for bindRetained/retainedEach; with no paths it plans the full tracked source scope. --rename-mount-api uses compiler-aware exact-symbol renames for retained mount APIs and rewrites relative TypeScript module literals. --route-legacy-widgets moves the four DOM-backed compatibility imports from toolkit.ts to private legacy modules without changing local bindings. Default mode prints a stable plan; --write edits files.",
  ].join("\n");
}
function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
    if (options.help) {
      console.log(usage());
      return;
    }
  } catch (error) {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  try {
    const results = migrateFiles(options.paths, {
      write: options.write,
      helpersOnly: options.helpersOnly,
      typedColorsOnly: options.typedColorsOnly,
      renameWidgetExports: options.renameWidgetExports,
      renameWidgetInternals: options.renameWidgetInternals,
      renameKernelTerminology: options.renameKernelTerminology,
      renameReactiveHelpers: options.renameReactiveHelpers,
      renameMountApi: options.renameMountApi,
      routeLegacyWidgets: options.routeLegacyWidgets,
    });
    const mode = options.write ? "updated" : "would update";
    console.log(
      `${mode} ${String(results.length)} file(s), ${String(results.reduce((total, result) => total + result.changes.length, 0))} edit(s).`,
    );
    if (!options.write) for (const result of results) console.log(`\n${result.diff}`);
    for (const result of results)
      for (const finding of result.unsupported) console.log(`\n? ${finding}`);
  } catch (error) {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
if (import.meta.main) main();
