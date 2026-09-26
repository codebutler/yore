import ts from "typescript-api";
import { createHash } from "node:crypto";
import { extname, posix } from "node:path";

export const BASELINE = "6fe6311af71d3d4efd64d452409b8ba7cf7c9bf2";
export const REGISTRY_PATH = "sdk/system/apps/internal/app-catalog.ts";
export const FROZEN_REGISTRY_PATH = "sdk/system/apps.ts";
export const EXPECTED_STATIC_APPS = 92;
export const REVIEWED_REGISTRY_RELOCATIONS = Object.freeze([
  Object.freeze({
    from: {
      path: FROZEN_REGISTRY_PATH,
      sha256: "920dbc7a0821c0f001ee6b17077b0f30d13a1780d5b50e61529106f9a56fd5b9",
    },
    to: {
      path: REGISTRY_PATH,
      sha256: "bf7c1278fbe8e3721529f9be71eb219888fb0d4ed9558532e0cf5f9e07d521cc",
    },
    review: "A1 pure static catalog extraction",
  }),
]);

const MANIFEST_FIELDS = [
  "opens",
  "openMimes",
  "openExts",
  "secondaryOpens",
  "scheme",
  "schemes",
  "packages",
  "help",
];
const SPECIAL_SURFACES = new Set([
  "AssistantCharacter",
  "AudioPlayer",
  "CameraSource",
  "Canvas",
  "CardTable",
  "CodeEditor",
  "EngineSurface",
  "FlashConsole",
  "HtmlDocument",
  "HtmlView",
  "MediaPlayer",
  "PdfPages",
  "PdfThumbnails",
  "RichTextEditor",
  "Sheet",
  "Slide",
  "TerminalSurface",
  "VectorCanvas",
  "VideoPlayer",
  "Wasm4Console",
  "WebView",
]);
const BROWSER_GLOBALS = new Set([
  "AudioContext",
  "BroadcastChannel",
  "ImageData",
  "OffscreenCanvas",
  "SharedArrayBuffer",
  "Worker",
  "document",
  "indexedDB",
  "localStorage",
  "location",
  "navigator",
  "requestAnimationFrame",
  "sessionStorage",
  "window",
]);
const SERVICE_IMPORTS = [
  ["audio", /(^|\/)audio(?:\.|\/)/],
  ["clipboard", /clipboard/],
  ["media", /media|camera/],
  ["network", /network|net-web|net-fs|vnet|yorelink|shell-server/],
  ["scheduling", /schedul|timer/],
  ["speech", /speech|tts/],
  ["storage", /storage|persistent|indexed/],
  ["vfs", /(^|\/)vfs(?:\.|\/)|file-system|host-fs/],
  ["worker", /worker|futex|shared-memory|make-worker/],
];
const ASSET_EXTENSIONS = new Set([
  ".bin",
  ".cjs",
  ".data",
  ".gif",
  ".html",
  ".iso",
  ".jpeg",
  ".jpg",
  ".json",
  ".md",
  ".mjs",
  ".mp3",
  ".mp4",
  ".pdf",
  ".png",
  ".rom",
  ".svg",
  ".wasm",
  ".wav",
  ".woff2",
  ".zip",
]);
const GRAPH_BOUNDARIES = new Map([
  [FROZEN_REGISTRY_PATH, "runtime-selected application catalog"],
  [REGISTRY_PATH, "pure static application catalog"],
  ["sdk/system/windows/toolkit-app.ts", "shared application mount/composition root"],
  ["sdk/gui/toolkit.ts", "toolkit export barrel"],
]);

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function sourceFile(path, text) {
  const extension = extname(path).toLowerCase();
  const kind =
    extension === ".tsx"
      ? ts.ScriptKind.TSX
      : extension === ".jsx"
        ? ts.ScriptKind.JSX
        : [".js", ".mjs", ".cjs"].includes(extension)
          ? ts.ScriptKind.JS
          : ts.ScriptKind.TS;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
  if (source.parseDiagnostics.length)
    throw new Error(`${path}: TypeScript parse failed (${source.parseDiagnostics.length})`);
  return source;
}

function location(source, node, path = source.fileName) {
  const start = source.getLineAndCharacterOfPosition(node.getStart(source));
  return { path, line: start.line + 1, column: start.character + 1 };
}

function propertyName(node) {
  if (!node) return null;
  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node) || ts.isNumericLiteral(node))
    return node.text;
  return null;
}

function objectProperty(object, name) {
  return object.properties.find(
    (property) => ts.isPropertyAssignment(property) && propertyName(property.name) === name,
  );
}

function exportedInitializer(source, name) {
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const exported = statement.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    );
    if (!exported) continue;
    for (const declaration of statement.declarationList.declarations)
      if (ts.isIdentifier(declaration.name) && declaration.name.text === name)
        return declaration.initializer ?? null;
  }
  return null;
}

function expressionText(source, node) {
  return node.getText(source).replace(/\s+/g, " ").slice(0, 240);
}

function staticValue(source, node, constants = new Map(), seen = new Set()) {
  if (!node) return { resolved: false, expression: "<missing>" };
  if (ts.isStringLiteralLike(node)) return { resolved: true, value: node.text };
  if (ts.isNumericLiteral(node)) return { resolved: true, value: Number(node.text) };
  if (node.kind === ts.SyntaxKind.TrueKeyword) return { resolved: true, value: true };
  if (node.kind === ts.SyntaxKind.FalseKeyword) return { resolved: true, value: false };
  if (node.kind === ts.SyntaxKind.NullKeyword) return { resolved: true, value: null };
  if (ts.isParenthesizedExpression(node))
    return staticValue(source, node.expression, constants, seen);
  if (ts.isIdentifier(node) && constants.has(node.text) && !seen.has(node.text)) {
    const next = new Set(seen);
    next.add(node.text);
    return staticValue(source, constants.get(node.text), constants, next);
  }
  if (ts.isArrayLiteralExpression(node)) {
    const values = [];
    for (const element of node.elements) {
      const value = staticValue(source, element, constants, seen);
      if (!value.resolved) return { resolved: false, expression: expressionText(source, node) };
      values.push(value.value);
    }
    return { resolved: true, value: values };
  }
  if (ts.isObjectLiteralExpression(node)) {
    const value = {};
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property))
        return { resolved: false, expression: expressionText(source, node) };
      const name = propertyName(property.name);
      const child = staticValue(source, property.initializer, constants, seen);
      if (name === null || !child.resolved)
        return { resolved: false, expression: expressionText(source, node) };
      value[name] = child.value;
    }
    return { resolved: true, value };
  }
  return { resolved: false, expression: expressionText(source, node) };
}

function constantsOf(source) {
  const constants = new Map();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    if (!(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const declaration of statement.declarationList.declarations)
      if (ts.isIdentifier(declaration.name) && declaration.initializer)
        constants.set(declaration.name.text, declaration.initializer);
  }
  return constants;
}

function moduleLiteral(node, constants = new Map(), seen = new Set()) {
  if (!node) return null;
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isIdentifier(node) && constants.has(node.text) && !seen.has(node.text)) {
    const next = new Set(seen);
    next.add(node.text);
    return moduleLiteral(constants.get(node.text), constants, next);
  }
  if (
    ts.isNewExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "URL"
  )
    return moduleLiteral(node.arguments?.[0], constants, seen);
  if (ts.isPropertyAccessExpression(node) && node.name.text === "href")
    return moduleLiteral(node.expression, constants, seen);
  return null;
}

function dynamicImports(source, node, constants = new Map()) {
  const literals = [];
  const unresolved = [];
  const walk = (child) => {
    if (ts.isCallExpression(child) && child.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const literal = moduleLiteral(child.arguments[0], constants);
      if (literal) literals.push({ specifier: literal, node: child });
      else unresolved.push({ expression: expressionText(source, child), node: child });
    }
    ts.forEachChild(child, walk);
  };
  walk(node);
  return { literals, unresolved };
}

export function parseRegistry(text, path = REGISTRY_PATH) {
  const source = sourceFile(path, text);
  const imports = new Map();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteralLike(statement.moduleSpecifier))
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements)
      imports.set(element.name.text, {
        imported: element.propertyName?.text ?? element.name.text,
        specifier: statement.moduleSpecifier.text,
        evidence: location(source, statement, path),
      });
  }
  let initializer = exportedInitializer(source, "APPS");
  if (
    initializer &&
    ts.isCallExpression(initializer) &&
    ts.isPropertyAccessExpression(initializer.expression) &&
    ts.isIdentifier(initializer.expression.expression) &&
    initializer.expression.expression.text === "Object" &&
    initializer.expression.name.text === "freeze" &&
    initializer.arguments.length === 1
  )
    initializer = initializer.arguments[0];
  if (!initializer || !ts.isObjectLiteralExpression(initializer))
    throw new Error(`${path}: exported APPS object was not found`);
  const apps = [];
  for (const property of initializer.properties) {
    if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.initializer))
      throw new Error(
        `${path}:${location(source, property, path).line}: APPS must map IDs to imports`,
      );
    const id = propertyName(property.name);
    const imported = imports.get(property.initializer.text);
    if (!id || !imported)
      throw new Error(`${path}:${location(source, property, path).line}: unresolved APPS manifest`);
    apps.push({
      id,
      local: property.initializer.text,
      ...imported,
      evidence: location(source, property),
    });
  }
  return { apps, hash: sha256(text) };
}

export function resolveTrackedPath(from, specifier, paths) {
  if (!specifier.startsWith(".") && !specifier.startsWith("/")) return null;
  const raw = specifier.startsWith("/")
    ? specifier.slice(1)
    : posix.normalize(posix.join(posix.dirname(from), specifier));
  const candidates = extname(raw)
    ? [raw]
    : [`${raw}.ts`, `${raw}.tsx`, `${raw}.js`, `${raw}.mjs`, posix.join(raw, "index.ts")];
  return candidates.find((candidate) => paths.has(candidate)) ?? null;
}

export function parseManifest(text, path, exportName, paths) {
  const source = sourceFile(path, text);
  const constants = constantsOf(source);
  const initializer = exportedInitializer(source, exportName);
  if (!initializer || !ts.isObjectLiteralExpression(initializer))
    throw new Error(`${path}: exported ${exportName} object was not found`);
  const kindProperty = objectProperty(initializer, "kind");
  const kind = staticValue(source, kindProperty?.initializer, constants);
  if (!kind.resolved || typeof kind.value !== "string")
    throw new Error(`${path}: ${exportName}.kind is not a static string`);
  const moduleProperty = objectProperty(initializer, "module");
  const moduleImports = moduleProperty
    ? dynamicImports(source, moduleProperty.initializer, constants)
    : { literals: [], unresolved: [] };
  const moduleSpecifier =
    moduleImports.literals.length === 1 ? moduleImports.literals[0].specifier : null;
  const entry = moduleSpecifier ? resolveTrackedPath(path, moduleSpecifier, paths) : null;
  const declared = {};
  const unresolved = [];
  for (const field of MANIFEST_FIELDS) {
    const property = objectProperty(initializer, field);
    if (!property) continue;
    const parsed = staticValue(source, property.initializer, constants);
    if (parsed.resolved) declared[field] = parsed.value;
    else
      unresolved.push({
        field,
        expression: parsed.expression,
        evidence: location(source, property, path),
        status: "needs-review",
        owner: "native-runtime:manifest-resolution",
      });
  }
  for (const found of moduleImports.unresolved)
    unresolved.push({
      field: "module",
      expression: found.expression,
      evidence: location(source, found.node, path),
      status: "needs-review",
      owner: "native-runtime:module-resolution",
    });
  if (moduleImports.literals.length > 1)
    unresolved.push({
      field: "module",
      expression: `conditional entries: ${moduleImports.literals.map(({ specifier }) => specifier).join(", ")}`,
      evidence: location(source, moduleProperty, path),
      status: "needs-review",
      owner: "native-runtime:module-resolution",
    });
  if (!moduleSpecifier || !entry)
    unresolved.push({
      field: "module",
      expression: moduleProperty ? expressionText(source, moduleProperty.initializer) : "<missing>",
      evidence: location(source, moduleProperty ?? initializer, path),
      status: "needs-review",
      owner: "native-runtime:module-resolution",
    });
  return {
    kind: kind.value,
    entry,
    moduleSpecifier,
    declared,
    unresolved,
    hash: sha256(text),
    exportName,
  };
}

function calleeName(expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  return "";
}

function dependencyEvidence(type, name, source, node, path, extra = {}) {
  const candidate = type.endsWith("-candidate") || type.endsWith("-available");
  return {
    type,
    name,
    evidence: location(source, node, path),
    status:
      type === "unresolved-dynamic"
        ? "needs-runtime"
        : candidate
          ? "needs-review"
          : type === "type-only-edge"
            ? "ast-proven-nonruntime"
            : "ast-proven-edge",
    owner:
      type === "unresolved-dynamic"
        ? "native-runtime:dynamic-resolution"
        : candidate
          ? "native-app:review"
          : "native-app",
    ...extra,
  };
}

function evidenceKey(item) {
  return JSON.stringify([item.type, item.name, item.expression ?? "", item.target ?? ""]);
}

function compactEvidence(id, item) {
  return {
    id,
    type: item.type,
    name: item.name,
    at: `${item.evidence.path}:${item.evidence.line}:${item.evidence.column}`,
    ...(item.target ? { target: item.target } : {}),
    ...(item.expression ? { expression: item.expression } : {}),
  };
}

function normalizedScannedEvidence(item) {
  return {
    type: item.type,
    name: item.name,
    path: item.evidence.path,
    target: item.target ?? "",
    expression: item.expression ?? "",
  };
}

function normalizedCompactEvidence(item, fallbackId) {
  const at = item?.at ?? "";
  return {
    type: item?.type ?? "missing",
    name: item?.name ?? fallbackId,
    path: at.split(":").slice(0, -2).join(":"),
    target: item?.target ?? "",
    expression: item?.expression ?? "",
  };
}

function normalizedEvidenceKey(item) {
  return JSON.stringify([item.type, item.name, item.path, item.target, item.expression]);
}

export function scanAppGraph({ entry, read, paths }) {
  const visited = new Set();
  const evidence = new Map();
  const normalizedEvidence = new Map();
  const appDirectory = posix.dirname(entry);
  let staticEdges = 0;
  let typeOnlyEdges = 0;
  const add = (item) => {
    evidence.set(evidenceKey(item), item);
    const normalized = normalizedScannedEvidence(item);
    normalizedEvidence.set(normalizedEvidenceKey(normalized), normalized);
  };
  const visit = (path) => {
    if (!path || visited.has(path) || !paths.has(path)) return;
    visited.add(path);
    const text = read(path);
    const source = sourceFile(path, text);
    const constants = constantsOf(source);
    const importedSpecials = new Map();
    const edge = (specifier, node, { dynamic = false, typeOnly = false } = {}) => {
      if (!specifier) {
        add(
          dependencyEvidence("unresolved-dynamic", "module", source, node, path, {
            expression: expressionText(source, node),
          }),
        );
        return;
      }
      const target = resolveTrackedPath(path, specifier, paths);
      if (!target) {
        if (!specifier.startsWith(".") && !specifier.startsWith("/"))
          add(
            dependencyEvidence("graph-boundary", "bare-package", source, node, path, {
              target: specifier,
            }),
          );
        else
          add(
            dependencyEvidence("unresolved-dynamic", "module", source, node, path, {
              expression: specifier,
            }),
          );
        return;
      }
      if (typeOnly) {
        typeOnlyEdges++;
        return;
      }
      staticEdges++;
      if (dynamic)
        add(dependencyEvidence("static-dynamic-import", specifier, source, node, path, { target }));
      if (target.startsWith("vendor/")) {
        add(dependencyEvidence("graph-boundary", "vendor", source, node, path, { target }));
        return;
      }
      const boundary =
        GRAPH_BOUNDARIES.get(target) ??
        (target.startsWith(`${appDirectory}/`)
          ? null
          : "shared source outside the app entry directory");
      if (boundary) {
        add(dependencyEvidence("graph-boundary", boundary, source, node, path, { target }));
        return;
      }
      if (![".ts", ".tsx", ".js", ".mjs", ".cjs"].includes(extname(target))) {
        add(dependencyEvidence("asset-reference", target, source, node, path));
        return;
      }
      visit(target);
    };
    const walk = (node) => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
        const specifier = node.moduleSpecifier.text;
        const bindings = node.importClause?.namedBindings;
        const typeOnly =
          !!node.importClause &&
          (node.importClause.isTypeOnly ||
            (!node.importClause.name &&
              !!bindings &&
              ts.isNamedImports(bindings) &&
              bindings.elements.length > 0 &&
              bindings.elements.every((element) => element.isTypeOnly)));
        if (typeOnly) {
          edge(specifier, node, { typeOnly: true });
          return;
        }
        for (const [service, pattern] of SERVICE_IMPORTS)
          if (pattern.test(specifier))
            add(
              dependencyEvidence("service-import-candidate", service, source, node, path, {
                target: specifier,
              }),
            );
        if (bindings && ts.isNamedImports(bindings))
          for (const element of bindings.elements) {
            const imported = element.propertyName?.text ?? element.name.text;
            if (!element.isTypeOnly && SPECIAL_SURFACES.has(imported)) {
              importedSpecials.set(element.name.text, imported);
              add(
                dependencyEvidence(
                  "special-surface-import-available",
                  imported,
                  source,
                  element,
                  path,
                  { target: specifier },
                ),
              );
            }
          }
        edge(specifier, node);
      } else if (
        ts.isExportDeclaration(node) &&
        node.moduleSpecifier &&
        ts.isStringLiteralLike(node.moduleSpecifier)
      ) {
        const typeOnly =
          node.isTypeOnly ||
          (!!node.exportClause &&
            ts.isNamedExports(node.exportClause) &&
            node.exportClause.elements.length > 0 &&
            node.exportClause.elements.every((element) => element.isTypeOnly));
        edge(node.moduleSpecifier.text, node, { typeOnly });
      } else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword
      ) {
        const specifier = moduleLiteral(node.arguments[0], constants);
        edge(specifier, node, { dynamic: true });
      } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const name = calleeName(node.expression);
        if (["loadAppModule", "openApp", "launchApp"].includes(name)) {
          const targetId = moduleLiteral(node.arguments?.[0], constants);
          add(
            dependencyEvidence(
              "cross-app-runtime-candidate",
              targetId ?? "computed-app-id",
              source,
              node,
              path,
              targetId ? { target: targetId } : { expression: expressionText(source, node) },
            ),
          );
        }
        if (name === "fetch") {
          const asset = moduleLiteral(node.arguments?.[0], constants);
          if (asset && ASSET_EXTENSIONS.has(extname(asset).toLowerCase()))
            add(dependencyEvidence("asset-reference", asset, source, node, path));
        }
        const workerLike = /worker/i.test(name) && !/createWorkerAudio/.test(name);
        if (workerLike) {
          const specifier = moduleLiteral(node.arguments?.[0], constants);
          const target = specifier ? resolveTrackedPath(path, specifier, paths) : null;
          if (target) {
            add(dependencyEvidence("worker-entry", name, source, node, path, { target }));
            visit(target);
          } else
            add(
              dependencyEvidence("unresolved-dynamic", "worker", source, node, path, {
                expression: expressionText(source, node),
              }),
            );
        }
        if (name === "URL") {
          const specifier = moduleLiteral(node, constants);
          if (specifier && ASSET_EXTENSIONS.has(extname(specifier).toLowerCase()))
            add(dependencyEvidence("asset-reference", specifier, source, node, path));
        }
      }
      if (ts.isIdentifier(node)) {
        const special = importedSpecials.get(node.text);
        const usedAsValue =
          (ts.isNewExpression(node.parent) && node.parent.expression === node) ||
          (ts.isCallExpression(node.parent) && node.parent.expression === node);
        if (special && usedAsValue)
          add(dependencyEvidence("special-surface-use", special, source, node, path));
        if (BROWSER_GLOBALS.has(node.text)) {
          const type = ["localStorage", "sessionStorage", "indexedDB"].includes(node.text)
            ? "storage-global-candidate"
            : "browser-global-candidate";
          add(dependencyEvidence(type, node.text, source, node, path));
        }
      }
      ts.forEachChild(node, walk);
    };
    walk(source);
  };
  visit(entry);
  return {
    files: visited.size,
    staticEdges,
    typeOnlyEdges,
    evidence: [...evidence.values()].sort((a, b) => evidenceKey(a).localeCompare(evidenceKey(b))),
    normalizedEvidence: [...normalizedEvidence.values()].sort((a, b) =>
      normalizedEvidenceKey(a).localeCompare(normalizedEvidenceKey(b)),
    ),
  };
}

function implicitSchemes(id, declared) {
  const explicit = [
    declared.scheme,
    ...(Array.isArray(declared.schemes) ? declared.schemes : []),
  ].filter((value) => typeof value === "string");
  return [...new Set([id, ...explicit])];
}

export function buildInventory({ read, paths, sourceRevision = BASELINE }) {
  // The frozen commit predates the pure-catalog extraction. Selecting by the
  // tracked graph keeps the baseline artifact reproducible while current scans
  // read the actual catalog rather than the runtime registry re-export.
  const registryPath = paths.has(REGISTRY_PATH) ? REGISTRY_PATH : FROZEN_REGISTRY_PATH;
  const registryText = read(registryPath);
  const registry = parseRegistry(registryText, registryPath);
  const apps = [];
  const allEvidence = new Map();
  for (const app of registry.apps) {
    const manifestPath = resolveTrackedPath(registryPath, app.specifier, paths);
    if (!manifestPath) throw new Error(`${app.id}: manifest ${app.specifier} is not tracked`);
    const manifest = parseManifest(read(manifestPath), manifestPath, app.imported, paths);
    const graph = manifest.entry
      ? scanAppGraph({ entry: manifest.entry, read, paths })
      : { files: 0, staticEdges: 0, typeOnlyEdges: 0, evidence: [], normalizedEvidence: [] };
    const keys = [];
    for (const item of graph.evidence) {
      const key = evidenceKey(item);
      allEvidence.set(key, item);
      keys.push(key);
    }
    const handlers = {
      ...(manifest.declared.opens?.length ? { opens: manifest.declared.opens } : {}),
      ...(manifest.declared.openMimes?.length ? { mimes: manifest.declared.openMimes } : {}),
      ...(manifest.declared.openExts?.length ? { extensions: manifest.declared.openExts } : {}),
      ...(manifest.declared.secondaryOpens?.length
        ? { secondary: manifest.declared.secondaryOpens }
        : {}),
      schemes: implicitSchemes(app.id, manifest.declared),
    };
    apps.push({
      id: app.id,
      kind: manifest.kind,
      manifest: {
        path: manifestPath,
        ...(manifest.exportName === "manifest" ? {} : { exportName: manifest.exportName }),
        sha256: manifest.hash,
        at: `${app.evidence.path}:${app.evidence.line}:${app.evidence.column}`,
      },
      entries: { app: manifest.entry },
      declaredHandlers: handlers,
      ...(manifest.declared.packages?.length
        ? { declaredPackages: manifest.declared.packages }
        : {}),
      ...(manifest.declared.help ? { declaredHelp: manifest.declared.help } : {}),
      ...(manifest.unresolved.length ? { unresolvedManifest: manifest.unresolved } : {}),
      graph: {
        files: graph.files,
        runtimeStaticEdges: graph.staticEdges,
        typeOnlyEdges: graph.typeOnlyEdges,
      },
      evidenceKeys: keys,
      review: { status: "unreviewed", owner: `native-app:${app.id}` },
    });
    // Preserve exact per-app source paths for in-process drift comparison.
    // The compact frozen artifact intentionally shares evidence records, so
    // this metadata is non-enumerable and cannot alter its canonical bytes.
    Object.defineProperty(apps.at(-1), "normalizedEvidence", {
      value: graph.normalizedEvidence,
      enumerable: false,
    });
  }
  const sortedEvidence = [...allEvidence.entries()].sort(([a], [b]) => a.localeCompare(b));
  const evidenceIds = new Map(sortedEvidence.map(([key], index) => [key, index + 1]));
  const evidence = sortedEvidence.map(([, item], index) => compactEvidence(index + 1, item));
  for (const app of apps) {
    app.evidence = app.evidenceKeys.map((key) => evidenceIds.get(key));
    delete app.evidenceKeys;
  }
  const kindCounts = Object.fromEntries(
    [...new Set(apps.map((app) => app.kind))]
      .sort()
      .map((kind) => [kind, apps.filter((app) => app.kind === kind).length]),
  );
  return {
    schemaVersion: 1,
    status: "partial-m0-evidence",
    baseline: {
      commit: sourceRevision,
      registry: { path: registryPath, sha256: registry.hash },
    },
    generated: {
      command: "/opt/homebrew/bin/bun scripts/renderer/check-native-desktop-inventory.mjs --write",
      generator: "scripts/renderer/check-native-desktop-inventory.mjs",
      handEdit: false,
    },
    boundaries: {
      included:
        "Tracked TypeScript/JavaScript in each manifest app entry directory, reachable through literal relative imports from that entry.",
      stopped:
        "Shared source outside the app entry directory, catalog/toolkit barrels, bare packages, vendor contents, generated artifacts, and non-code assets are recorded as boundaries or asset references, not expanded transitively.",
      caveat:
        "AST silence is not proof of no dependency. Computed imports/workers and runtime-selected URLs are unresolved evidence requiring trace/review.",
      omittedEmptyFields:
        "Missing declared handler/package/help/unresolved fields mean the baseline manifest omitted them; they do not prove no runtime dependency.",
    },
    evidencePolicies: {
      "asset-reference": { status: "ast-proven-edge", owner: "native-app" },
      "browser-global-candidate": { status: "needs-review", owner: "native-app:review" },
      "cross-app-runtime-candidate": { status: "needs-review", owner: "native-app:review" },
      "graph-boundary": { status: "ast-proven-edge", owner: "native-runtime:graph-boundary" },
      "service-import-candidate": { status: "needs-review", owner: "native-app:review" },
      "special-surface-import-available": {
        status: "availability-only",
        owner: "native-app:review",
      },
      "special-surface-use": { status: "ast-observed-use", owner: "native-app" },
      "static-dynamic-import": { status: "ast-proven-edge", owner: "native-app" },
      "storage-global-candidate": { status: "needs-review", owner: "native-app:review" },
      "unresolved-dynamic": {
        status: "needs-runtime",
        owner: "native-runtime:dynamic-resolution",
      },
      "worker-entry": { status: "ast-proven-edge", owner: "native-runtime:workers" },
    },
    driftPolicy: {
      baselineImmutable: true,
      lineOnlyMovementIgnored: true,
      unreviewedDependencyDrift: "reported-and-fails-check",
      futureReviewLedger: "docs/native-desktop-inventory-review.json",
      note: "Future reviewed implementation drift belongs in the review ledger; it must not rewrite this frozen baseline.",
    },
    counts: { staticApps: apps.length, kinds: kindCounts, evidence: evidence.length },
    dynamicRoster: {
      idSpace: "wren:<inode-id>",
      frozenStaticEntry: false,
      behaviorInScope: true,
      sources: [
        { path: "sdk/system/scripting/internal/droplet-manifest.ts", status: "source-reviewed" },
        { path: "sdk/wren/droplets.ts", status: "source-reviewed" },
        { path: registryPath, status: "source-reviewed" },
      ],
      owner: "native-runtime:dynamic-apps",
      review: "needs-runtime-registration-persistence-teardown-tests",
    },
    evidence,
    apps,
  };
}

function normalizedAppEvidence(app, catalog) {
  const exact = app.normalizedEvidence;
  const records = Array.isArray(exact)
    ? exact
    : (app.evidence ?? []).map((id) => normalizedCompactEvidence(catalog.get(id), id));
  return new Set(records.map(normalizedEvidenceKey));
}

function parseNormalizedEvidence(values, label, errors) {
  if (!Array.isArray(values)) {
    errors.push(`${label} must be an array`);
    return new Set();
  }
  const out = new Set();
  for (const [index, item] of values.entries()) {
    if (
      !item ||
      typeof item !== "object" ||
      typeof item.type !== "string" ||
      typeof item.name !== "string" ||
      typeof item.path !== "string" ||
      typeof item.target !== "string" ||
      typeof item.expression !== "string"
    ) {
      errors.push(`${label}[${index}] is not exact normalized evidence`);
      continue;
    }
    const key = normalizedEvidenceKey(item);
    if (out.has(key)) errors.push(`${label}[${index}] duplicates normalized evidence`);
    out.add(key);
  }
  return out;
}

function reviewedDriftByApp(frozen, current, options, errors) {
  const ledger = options.reviewLedger;
  const reviewed = new Map();
  if (!ledger) return reviewed;
  if (ledger.schemaVersion !== 1) errors.push("review ledger schemaVersion must be 1");
  if (ledger.baseline?.commit !== BASELINE)
    errors.push(`review ledger baseline commit must be ${BASELINE}`);
  if (
    ledger.baseline?.registry?.path !== frozen.baseline?.registry?.path ||
    ledger.baseline?.registry?.sha256 !== frozen.baseline?.registry?.sha256
  )
    errors.push("review ledger frozen registry identity is stale");
  if (
    ledger.currentCatalog?.path !== current.baseline?.registry?.path ||
    ledger.currentCatalog?.sha256 !== current.baseline?.registry?.sha256
  )
    errors.push("review ledger current catalog identity is stale");
  if (!Array.isArray(ledger.reviews)) {
    errors.push("review ledger reviews must be an array");
    return reviewed;
  }
  const knownApps = new Set((frozen.apps ?? []).map((app) => app.id));
  const reviewIds = new Set();
  for (const [reviewIndex, review] of ledger.reviews.entries()) {
    const reviewLabel = `review ledger reviews[${reviewIndex}]`;
    if (review?.status !== "reviewed") errors.push(`${reviewLabel} status must be reviewed`);
    if (typeof review?.id !== "string" || !review.id) errors.push(`${reviewLabel} id is required`);
    else if (reviewIds.has(review.id)) errors.push(`${reviewLabel} id is duplicated`);
    else reviewIds.add(review.id);
    if (typeof review?.owner !== "string" || !review.owner)
      errors.push(`${reviewLabel} owner is required`);
    if (!Array.isArray(review?.apps)) {
      errors.push(`${reviewLabel} apps must be an array`);
      continue;
    }
    for (const [appIndex, appReview] of review.apps.entries()) {
      const label = `${reviewLabel}.apps[${appIndex}]`;
      const id = appReview?.id;
      if (typeof id !== "string" || !id) {
        errors.push(`${label} id is required`);
        continue;
      }
      if (!knownApps.has(id)) errors.push(`${id}: review ledger names unknown app`);
      if (reviewed.has(id)) errors.push(`${id}: duplicate review ledger entry`);
      if (typeof appReview.migrationType !== "string" || !appReview.migrationType)
        errors.push(`${id}: review ledger migrationType is required`);
      const sources = Array.isArray(appReview.sources) ? appReview.sources : [appReview.source];
      const sourcePaths = new Set();
      if (sources.length === 0) errors.push(`${id}: review ledger source identity is incomplete`);
      for (const source of sources) {
        if (
          !source ||
          typeof source.path !== "string" ||
          !source.path ||
          !/^[0-9a-f]{64}$/.test(source.beforeSha256) ||
          !/^[0-9a-f]{64}$/.test(source.afterSha256)
        ) {
          errors.push(`${id}: review ledger source identity is incomplete`);
          continue;
        }
        if (sourcePaths.has(source.path))
          errors.push(`${id}: review ledger source identity duplicates ${source.path}`);
        sourcePaths.add(source.path);
      }
      const typeOnlyEdges = appReview.typeOnlyEdges;
      if (
        !typeOnlyEdges ||
        !Number.isInteger(typeOnlyEdges.before) ||
        !Number.isInteger(typeOnlyEdges.after)
      )
        errors.push(`${id}: review ledger type-only counts are incomplete`);
      const added = parseNormalizedEvidence(
        appReview.evidence?.added,
        `${id}.evidence.added`,
        errors,
      );
      const removed = parseNormalizedEvidence(
        appReview.evidence?.removed,
        `${id}.evidence.removed`,
        errors,
      );
      for (const item of added)
        if (removed.has(item))
          errors.push(`${id}: normalized evidence cannot be both added and removed`);
      reviewed.set(id, { appReview, added, removed });
    }
  }
  if (ledger.summary?.exactAppDeltas !== reviewed.size)
    errors.push("review ledger summary exactAppDeltas is stale");
  if (ledger.summary?.unexpectedDeltas !== 0)
    errors.push("review ledger summary must record zero unexpected deltas");
  const summaryGroups = ledger.summary?.migrationTypes;
  if (!Array.isArray(summaryGroups)) {
    errors.push("review ledger summary migrationTypes must be an array");
  } else {
    const actualGroups = new Map();
    for (const [id, { appReview }] of reviewed) {
      const ids = actualGroups.get(appReview.migrationType) ?? [];
      ids.push(id);
      actualGroups.set(appReview.migrationType, ids);
    }
    const summarizedTypes = new Set();
    for (const [index, group] of summaryGroups.entries()) {
      const label = `review ledger summary migrationTypes[${index}]`;
      if (typeof group?.type !== "string" || !group.type) {
        errors.push(`${label} type is required`);
        continue;
      }
      if (summarizedTypes.has(group.type)) errors.push(`${label} type is duplicated`);
      summarizedTypes.add(group.type);
      const actual = actualGroups.get(group.type) ?? [];
      if (
        group.count !== actual.length ||
        !Array.isArray(group.apps) ||
        !setsEqual(new Set(group.apps), new Set(actual))
      )
        errors.push(`${label} app summary is stale`);
    }
    for (const type of actualGroups.keys())
      if (!summarizedTypes.has(type))
        errors.push(`review ledger summary is missing migration type ${type}`);
  }
  return reviewed;
}

function setsEqual(left, right) {
  return left.size === right.size && [...left].every((item) => right.has(item));
}

export function compareFrozenInventory(frozen, current, options = {}) {
  const errors = [];
  if (frozen.baseline?.commit !== BASELINE) errors.push(`baseline commit must be ${BASELINE}`);
  if (
    frozen.counts?.staticApps !== EXPECTED_STATIC_APPS ||
    frozen.apps?.length !== EXPECTED_STATIC_APPS
  )
    errors.push(`frozen inventory must contain exactly ${EXPECTED_STATIC_APPS} static apps`);
  const frozenIds = frozen.apps?.map((app) => app.id) ?? [];
  const currentIds = current.apps.map((app) => app.id);
  if (new Set(frozenIds).size !== frozenIds.length)
    errors.push("frozen inventory has duplicate IDs");
  for (const id of frozenIds)
    if (!currentIds.includes(id)) errors.push(`current roster is missing ${id}`);
  for (const id of currentIds)
    if (!frozenIds.includes(id)) errors.push(`current roster added ${id}`);
  if (frozenIds.join("\n") !== currentIds.join("\n")) errors.push("registry order drifted");
  const currentById = new Map(current.apps.map((app) => [app.id, app]));
  const frozenEvidence = new Map((frozen.evidence ?? []).map((item) => [item.id, item]));
  const currentEvidence = new Map((current.evidence ?? []).map((item) => [item.id, item]));
  const reviewed = reviewedDriftByApp(frozen, current, options, errors);
  const consumedReviews = new Set();
  for (const app of frozen.apps ?? []) {
    const found = currentById.get(app.id);
    if (!found) continue;
    if (app.kind !== found.kind)
      errors.push(`${app.id}: kind drifted (${app.kind} -> ${found.kind})`);
    if (app.manifest.path !== found.manifest.path) errors.push(`${app.id}: manifest path drifted`);
    if ((app.manifest.exportName ?? "manifest") !== (found.manifest.exportName ?? "manifest"))
      errors.push(`${app.id}: manifest export drifted`);
    if (app.manifest.sha256 !== found.manifest.sha256)
      errors.push(`${app.id}: manifest changed from frozen baseline`);
    if (!found.entries.app) errors.push(`${app.id}: app entry is unresolved`);
    const before = normalizedAppEvidence(app, frozenEvidence);
    const after = normalizedAppEvidence(found, currentEvidence);
    const added = [...after].filter((item) => !before.has(item));
    const removed = [...before].filter((item) => !after.has(item));
    const review = reviewed.get(app.id);
    const reviewMatchesEvidence =
      review &&
      setsEqual(new Set(added), review.added) &&
      setsEqual(new Set(removed), review.removed);
    const reviewMatchesTypes =
      review &&
      review.appReview.typeOnlyEdges.before === app.graph.typeOnlyEdges &&
      review.appReview.typeOnlyEdges.after === found.graph.typeOnlyEdges;
    let reviewMatchesSource = false;
    if (review) {
      const sources = Array.isArray(review.appReview.sources)
        ? review.appReview.sources
        : [review.appReview.source];
      const entryDirectory = app.entries.app.slice(0, app.entries.app.lastIndexOf("/") + 1);
      reviewMatchesSource =
        sources.length > 0 &&
        sources.every((source) => {
          if (!source || typeof source.path !== "string") return false;
          const beforeHash = options.baselineSourceHashes?.get(source.path);
          const afterHash = options.currentSourceHashes?.get(source.path);
          return (
            (source.path === app.entries.app || source.path.startsWith(entryDirectory)) &&
            (source.path === found.entries.app || source.path.startsWith(entryDirectory)) &&
            beforeHash === source.beforeSha256 &&
            afterHash === source.afterSha256
          );
        });
      if (!reviewMatchesEvidence)
        errors.push(`${app.id}: reviewed dependency evidence delta is stale`);
      if (!reviewMatchesTypes) errors.push(`${app.id}: reviewed type-only edge counts are stale`);
      if (!reviewMatchesSource) errors.push(`${app.id}: reviewed source identity is stale`);
      if (!added.length && !removed.length && app.graph.typeOnlyEdges === found.graph.typeOnlyEdges)
        errors.push(`${app.id}: review ledger entry no longer describes dependency drift`);
      if (reviewMatchesEvidence && reviewMatchesTypes && reviewMatchesSource)
        consumedReviews.add(app.id);
    }
    if ((added.length || removed.length) && !reviewMatchesEvidence)
      errors.push(
        `${app.id}: unreviewed dependency evidence drift (+${added.length}/-${removed.length})`,
      );
    if (app.graph.typeOnlyEdges !== found.graph.typeOnlyEdges && !reviewMatchesTypes)
      errors.push(
        `${app.id}: type-only edge count drifted (${app.graph.typeOnlyEdges} -> ${found.graph.typeOnlyEdges}); this is non-runtime evidence but still requires review`,
      );
  }
  for (const id of reviewed.keys())
    if (!consumedReviews.has(id) && !errors.some((error) => error.startsWith(`${id}:`)))
      errors.push(`${id}: review ledger entry was not consumed`);
  const reviewedCatalogRelocation = REVIEWED_REGISTRY_RELOCATIONS.some(
    ({ from, to }) =>
      frozen.baseline?.registry?.path === from.path &&
      frozen.baseline?.registry?.sha256 === from.sha256 &&
      current.baseline?.registry?.path === to.path &&
      current.baseline?.registry?.sha256 === to.sha256,
  );
  if (
    frozen.baseline?.registry?.sha256 !== current.baseline.registry.sha256 &&
    !reviewedCatalogRelocation
  )
    errors.push("app registry changed from frozen baseline");
  return [...new Set(errors)];
}
