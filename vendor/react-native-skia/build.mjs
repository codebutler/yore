// Source build, not an application drawing adapter. Upstream sources stay intact.
import ts from "typescript-api";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sha256, verifySources } from "../../scripts/native/vendor-skia-sources.mjs";

const root = dirname(fileURLToPath(import.meta.url));
process.chdir(resolve(root, "../.."));
const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
verifySources(root, manifest);
const upstream = join(root, "upstream/packages/skia/src");
const declarations = join(root, "declarations");
const deps = join(root, "type-dependencies");
rmSync(declarations, { recursive: true, force: true });
mkdirSync(declarations, { recursive: true });

// Preserve the exact maintained interface, including its full method signatures.
// Pulling Reanimated's entrypoint would also pull its unrelated native UI types.
const sharedSource = ts.createSourceFile(
  "commonTypes.ts",
  readFileSync(join(deps, "react-native-reanimated/src/commonTypes.ts"), "utf8"),
  ts.ScriptTarget.Latest,
  true,
);
const shared = sharedSource.statements.filter(
  (node) => ts.isInterfaceDeclaration(node) && node.name.text === "SharedValue",
);
if (shared.length !== 1 || shared[0].heritageClauses)
  throw new Error("SharedValue extraction needs review after upstream change");
writeFileSync(
  join(declarations, "SharedValue.d.ts"),
  "// Generated verbatim from pinned Reanimated commonTypes.ts; see SOURCE.md.\n" +
    shared[0].getText(sharedSource) +
    "\n",
);

const canvasKit = join(declarations, "dependencies/canvaskit/index.d.cts");
const canvasKitSource = readFileSync(resolve(root, "../canvaskit/canvaskit.d.cts"), "utf8");
const canvasKitManifest = JSON.parse(
  readFileSync(resolve(root, "../canvaskit/manifest.json"), "utf8"),
);
if (sha256(canvasKitSource) !== canvasKitManifest.sha256["canvaskit.d.cts"])
  throw new Error("CanvasKit declarations changed without manifest update");
mkdirSync(dirname(canvasKit), { recursive: true });
// TS6+ lib.dom now owns these real WebGPU declarations. The older ambient
// @webgpu/types package conflicts with them; no replacement interfaces needed.
writeFileSync(
  canvasKit,
  canvasKitSource.replace(
    '/// <reference types="@webgpu/types" />',
    "// WebGPU types are supplied by TypeScript 6+ lib.dom.",
  ),
);
const paths = {
  "canvaskit-wasm": [canvasKit],
  react: [join(declarations, "dependencies/react/index.d.ts")],
  csstype: [join(declarations, "dependencies/csstype/index.d.ts")],
  "react-native-reanimated": [join(declarations, "SharedValue.d.ts")],
};
const generated = {};
generated[relative(root, canvasKit)] = sha256(readFileSync(canvasKit));
for (const [source, target] of [
  ["@types/react/index.d.ts", paths.react[0]],
  ["@types/react/global.d.ts", join(declarations, "dependencies/react/global.d.ts")],
  ["csstype/index.d.ts", paths.csstype[0]],
]) {
  const bytes = rewrite(readFileSync(join(deps, source), "utf8"), target);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
  generated[relative(root, target)] = sha256(bytes);
}
const options = {
  jsx: ts.JsxEmit.Preserve,
  strict: true,
  skipLibCheck: false,
  types: [],
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ["lib.esnext.d.ts", "lib.dom.d.ts"],
  paths,
  declaration: true,
  emitDeclarationOnly: true,
  noEmitOnError: true,
  rootDir: upstream,
  outDir: declarations,
};
const program = ts.createProgram([join(upstream, "skia/types/index.ts")], options);
const diagnostics = ts.getPreEmitDiagnostics(program);
if (diagnostics.length)
  throw new Error(
    ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCurrentDirectory: () => root,
      getCanonicalFileName: (path) => path,
      getNewLine: () => "\n",
    }),
  );

function localSpecifier(from, target) {
  const path = relative(dirname(from), target)
    .replaceAll("\\", "/")
    .replace(/\.d\.ts$/, ".js")
    .replace(/\.d\.cts$/, ".cjs");
  return path.startsWith(".") ? path : `./${path}`;
}
// Rewrite emitted declaration imports to local files, never source/runtime imports.
function rewrite(text, filename) {
  const source = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true);
  const edits = [];
  function visit(node) {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const spec = node.moduleSpecifier;
      const target = paths[spec.text]?.[0];
      if (target)
        edits.push([
          spec.getStart(source),
          spec.getEnd(),
          JSON.stringify(localSpecifier(filename, target)),
        ]);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  for (const [start, end, value] of edits.reverse())
    text = text.slice(0, start) + value + text.slice(end);
  return text;
}
const emitted = program.emit(undefined, (path, text) => {
  const bytes = rewrite(text, path);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  generated[relative(root, path)] = sha256(bytes);
});
if (emitted.emitSkipped) throw new Error("Declaration emit failed");
for (const path of Object.keys(generated)) {
  const full = join(root, path);
  const bytes = readFileSync(full, "utf8").replace(
    /(from\s+["'])(\.[^"']+)(["'])/g,
    (match, before, spec, after) => {
      const base = resolve(dirname(full), spec);
      const resolved = [base, `${base}.d.ts`, join(base, "index.d.ts")].find(
        (candidate) => candidate.endsWith(".d.ts") && existsSync(candidate),
      );
      return resolved ? before + localSpecifier(full, resolved) + after : match;
    },
  );
  writeFileSync(full, bytes);
  generated[path] = sha256(bytes);
}

// Extract the factory's annotated signature from the maintained implementation.
const factorySource = ts.createSourceFile(
  "JsiSkia.ts",
  readFileSync(join(upstream, "skia/web/JsiSkia.ts"), "utf8"),
  ts.ScriptTarget.Latest,
  true,
);
const declaration = factorySource.statements
  .filter(ts.isVariableStatement)
  .flatMap((node) => node.declarationList.declarations)
  .find((node) => node.name.getText(factorySource) === "JsiSkApi");
const factory = declaration?.initializer;
if (
  !factory ||
  !ts.isArrowFunction(factory) ||
  factory.parameters.length !== 1 ||
  factory.parameters[0].type?.getText(factorySource) !== "CanvasKit" ||
  factory.type?.getText(factorySource) !== "Skia"
)
  throw new Error("Factory signature changed; review declaration generation");
const surfaceSource = ts.createSourceFile(
  "JsiSkSurface.ts",
  readFileSync(join(upstream, "skia/web/JsiSkSurface.ts"), "utf8"),
  ts.ScriptTarget.Latest,
  true,
);
const surfaceClass = surfaceSource.statements.find(
  (node) => ts.isClassDeclaration(node) && node.name?.text === "JsiSkSurface",
);
const surfaceConstructor = surfaceClass?.members.find(ts.isConstructorDeclaration);
if (
  !surfaceConstructor ||
  surfaceConstructor.parameters
    .map((parameter) => parameter.type?.getText(surfaceSource))
    .join(",") !== "CanvasKit,Surface" ||
  !surfaceClass.heritageClauses?.some(
    (clause) =>
      clause.token === ts.SyntaxKind.ImplementsKeyword &&
      clause.types.some((type) => type.getText(surfaceSource) === "SkSurface"),
  )
)
  throw new Error("Maintained surface constructor changed; review declaration generation");
const entryTypes =
  'import type { CanvasKit, Surface } from "./declarations/dependencies/canvaskit/index.cjs";\nimport type { Skia, SkSurface } from "./declarations/skia/types/index.js";\nexport * from "./declarations/skia/types/index.js";\nexport declare const JsiSkApi: (CanvasKit: CanvasKit) => Skia;\n/** Actual maintained class; host-owned CanvasKit surface enters the shared direct API here. */\nexport declare const JsiSkSurface: new (CanvasKit: CanvasKit, ref: Surface) => SkSurface;\n';
writeFileSync(join(root, "react-native-skia.d.mts"), entryTypes);
generated["react-native-skia.d.mts"] = sha256(entryTypes);
generated["declarations/SharedValue.d.ts"] = sha256(
  readFileSync(join(declarations, "SharedValue.d.ts")),
);

const build = await Bun.build({
  entrypoints: [join(root, "entry.mjs")],
  target: "browser",
  format: "esm",
  minify: false,
  sourcemap: "none",
});
if (!build.success || build.outputs.length !== 1) throw new Error(build.logs.join("\n"));
const bundle = await build.outputs[0].text();
writeFileSync(join(root, "react-native-skia.mjs"), bundle);
generated["react-native-skia.mjs"] = sha256(bundle);
writeFileSync(
  join(root, "generated.json"),
  JSON.stringify(
    {
      schema: 1,
      bun: Bun.version,
      typescript: ts.version,
      inputs: Object.fromEntries(
        ["manifest.json", "entry.mjs", "build.mjs", "../canvaskit/canvaskit.d.cts"].map((path) => [
          path,
          sha256(readFileSync(join(root, path))),
        ]),
      ),
      files: generated,
    },
    null,
    2,
  ) + "\n",
);
console.log(
  `Generated maintained web factory and ${Object.keys(generated).length} local artifacts`,
);
