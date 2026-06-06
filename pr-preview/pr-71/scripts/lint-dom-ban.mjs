// CI AST checker enforcing the pc-ui v2 sandbox contract on app + widget code:
//   1. DOM ban — app/widget code must not reference DOM/network globals. The
//      SES Compartment already makes them unreachable at runtime (gate D); this
//      lint catches the mistake at authoring time with a clear message.
//   2. App-import allowlist — app code may only import `pc-ui`, `pc-os/*`,
//      `pc-os-widgets/*`, or relative siblings within its own app dir. No
//      reaching into `js/system/**`, `/vendor/**`, or absolute `/js/...`.
//
// The Webview carve-out: a banned reference is allowed when it is lexically
// inside the function passed as the `onLoad` property of an object literal that
// is an argument to a `Webview(...)` call (the documented escape hatch for code
// that drives an embedded frame's own document). Matched by AST shape, never by
// comment.
//
// Parsing uses the TypeScript compiler API (already a devDependency) so .ts/.tsx
// parse natively. Run: `bun scripts/lint-dom-ban.mjs` (globs the scoped dirs,
// exits non-zero on any finding). `lintSource(code, filePath)` is the unit.
import ts from "typescript";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const BANNED = new Set([
  "document", "window", "Element", "HTMLElement", "Node", "Range", "Selection",
  "XMLHttpRequest", "fetch", "indexedDB", "localStorage", "WebSocket", "Worker",
  "eval",
  // DOM element / context / geometry CONSTRUCTOR globals. A compartment file
  // referencing one as a VALUE (typically `x instanceof CanvasRenderingContext2D`)
  // throws at runtime in SES — the global is undefined, so the instanceof RHS is
  // "not an object" and the whole app render crashes (caught by the ErrorBoundary
  // = a blank/error window). The compartment receives inert shapes (DrawSurface,
  // Rect), never these host constructors, so the reference is always a bug.
  "CanvasRenderingContext2D", "HTMLCanvasElement", "HTMLInputElement",
  "HTMLTextAreaElement", "HTMLSelectElement", "HTMLIFrameElement",
  "HTMLImageElement", "DOMRect", "DOMRectReadOnly",
]);

// DOM lib types banned at the TYPE level in the platform CONTRACT only
// (js/platform/contract.ts). Elsewhere a type-only DOM ref is harmless (it erases
// at transpile — js/ui/types.ts uses them for app-handler ergonomics), but the
// contract is the abstract PLATFORM-AGNOSTIC interface: a DOM type there is a real
// leak (a non-DOM backend literally cannot implement `host: HTMLElement` or
// `realize(): Node`), and the value-level ban can't see type positions. The
// agnostic substitute is an opaque handle / an inert shape (Rect, scalars).
const CONTRACT_DOM_TYPES = new Set([
  "Node", "Element", "Document", "DocumentFragment", "ShadowRoot",
  "HTMLElement", "HTMLCanvasElement", "HTMLInputElement", "HTMLTextAreaElement",
  "HTMLSelectElement", "HTMLIFrameElement", "HTMLImageElement",
  "DOMRect", "DOMRectReadOnly", "CanvasRenderingContext2D",
  "Event", "UIEvent", "KeyboardEvent", "PointerEvent", "MouseEvent",
  "FocusEvent", "WheelEvent", "DragEvent", "InputEvent", "DataTransfer",
  "FocusOptions", "ScrollIntoViewOptions", "AddEventListenerOptions",
  "EventListenerOrEventListenerObject", "CSSStyleDeclaration",
  "ResizeObserver", "MutationObserver", "File", "Blob", "FileList",
]);
// Grandfather list — DOM types currently in the contract, pending the de-DOM
// (replace with opaque handles / inert shapes). The lint HARD-FAILS on any DOM
// type NOT listed here, so no NEW leak can land; this list must shrink to empty.
// Keyed `<contract-file-basename>:<TypeName>` (line-independent so it survives
// edits). TODO(de-DOM contract): drive this to zero — see the plan.
const CONTRACT_DOM_GRANDFATHER = new Set([]);
function isContractFile(file) {
  const norm = file.split(sep).join("/");
  // The platform contract is the single file js/platform/contract.ts (was the
  // js/platform/contract/ dir before the collapse — match either form).
  return norm.includes("js/platform/contract/") || norm.endsWith("js/platform/contract.ts");
}

// Global objects whose members can reach the banned set (globalThis.document,
// self.fetch, top.indexedDB, …). The bare-identifier check misses these because
// the receiver isn't itself banned and the banned word is a property name.
const GLOBAL_OBJECTS = new Set(["globalThis", "self", "top", "parent", "frames"]);
// Members flagged on a global object: the DOM/network set plus `Function`
// (the eval-equivalent constructor — bare `Function` is caught separately, this
// covers the `globalThis.Function` / `new self.Function(...)` member form).
const GLOBAL_BANNED_MEMBERS = new Set([...BANNED, "Function"]);

// Files where the DOM ban applies (the no-DOM realms: app + chrome compartments,
// the shared-inert spec vocabulary, and the realm-agnostic pure-logic layer).
// The HOST realm is exempt — everything under js/runtime/** (the capability
// impls + boot bridge + host-realm chrome pending migration) and
// js/platform/<target>/** (the DOM backend impl: the renderer's DOM seam +
// platform mechanics). The abstract platform CONTRACT (js/platform/contract.ts)
// is type-only and stays DOM-banned at the value level. js/shared/** is pure
// realm-agnostic logic (geometry/virtualization math) importable by compartment
// AND host code, so it is DOM-banned too.
function isScopedFile(file) {
  const f = file.split(sep).join("/");
  if (f.includes("js/runtime/")) return false;
  // The abstract platform CONTRACT IS scoped: value-level DOM ban (it must carry
  // no runtime code) AND the contract-only type-level DOM ban (CONTRACT_DOM_TYPES).
  if (isContractFile(f)) return true;
  // Other platform impls (the DOM backend renderer/mechanics) are the host realm — exempt.
  if (f.includes("js/platform/")) return false;
  // hello-evil is a NEGATIVE-TEST fixture whose whole job is to ATTEMPT the
  // forbidden DOM access so the e2e can prove SES seals it. The e2e is its
  // check; exempt it from the static ban (real app code stays covered).
  if (f.includes("hello-evil/")) return false;
  return (
    f.includes("js/apps/") ||
    f.includes("js/test-apps/") ||
    f.includes("js/chrome/") ||
    f.includes("js/ui/") ||
    f.includes("js/shared/")
  );
}
// The import-allowlist (no sibling-app / system / vendor imports) applies to
// SANDBOXED app SOURCE only. A co-located bun test (`*.test.ts(x)`) is NOT
// sandboxed app code — it runs under `bun test` (host realm) and legitimately
// imports `bun:test` to assert the inert spec output of its app's widgets. The
// DOM-ban itself STILL applies to test files (a test must not poke DOM either);
// only the import-allowlist is relaxed. (App source files cannot import
// `bun:test` because they'd ship that specifier into the compartment, which the
// require map can't resolve — so the carve-out can't leak into real app code.)
function isTestFile(file) {
  const f = file.split(sep).join("/");
  return f.endsWith(".test.ts") || f.endsWith(".test.tsx");
}
function isAppFile(file) {
  const f = file.split(sep).join("/");
  return (f.includes("js/apps/") || f.includes("js/test-apps/")) && !isTestFile(file);
}

// Is `node` lexically inside a `Webview({ onLoad: fn })` callback body?
function insideWebviewOnLoad(node) {
  let fn = null;
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isArrowFunction(p) || ts.isFunctionExpression(p)) {
      // Is this function the value of an `onLoad` property?
      const prop = p.parent;
      if (
        prop &&
        ts.isPropertyAssignment(prop) &&
        prop.name &&
        prop.name.getText() === "onLoad"
      ) {
        const objLit = prop.parent;
        if (objLit && ts.isObjectLiteralExpression(objLit)) {
          const call = objLit.parent;
          if (
            call &&
            ts.isCallExpression(call) &&
            ts.isIdentifier(call.expression) &&
            call.expression.text === "Webview"
          ) {
            fn = p;
            break;
          }
        }
      }
    }
  }
  return fn != null;
}

// Bare specifiers permitted in compartment/app source: the pc-* SDK surfaces +
// the vendored Solid + Temporal runtimes exposed through the module map.
const ALLOWED_BARE = /^(pc-ui|pc-os|pc-os-widgets|solid|temporal)(\/.*)?$/;

export function lintSource(code, filePath) {
  if (!isScopedFile(filePath)) return [];
  const findings = [];
  const sf = ts.createSourceFile(
    filePath,
    code,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ true,
    filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  // A syntax error leaves the parser with a partial tree, silently skipping
  // banned references in the unparsed span — i.e. a "clean" lint on a file the
  // DOM ban could not actually verify. Fail loud instead of under-reporting.
  // `parseDiagnostics` is a TS-internal property pre-bound on the SourceFile
  // (chosen deliberately over the public getPreEmitDiagnostics, which needs a
  // Program); it's reliably an array — the `&&` guard is belt-and-suspenders.
  const parseDiags = sf.parseDiagnostics;
  if (parseDiags && parseDiags.length > 0) {
    return [{
      file: filePath,
      line: 1,
      message: `failed to parse (${parseDiags.length} syntax error(s)) — DOM ban could not be verified`,
    }];
  }
  const appScope = isAppFile(filePath);
  const contractScope = isContractFile(filePath);
  const base = filePath.split(sep).join("/").split("/").pop() ?? filePath;

  const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

  // Collect identifiers that are LOCALLY BOUND in this file (function/class
  // declarations, imports, top-level/scoped const/let/var). A reference to such
  // a name is the local binding, NOT the DOM global — e.g. the `Range`
  // PRIMITIVE (a spec'd pc-ui widget) shadows the DOM `Range` interface. The
  // dangerous global-value form (`new Range()` with no local `Range` in scope,
  // or `globalThis.Range`) is still caught: the member-access path is unchanged,
  // and a bare `Range` with no local binding remains flagged. This is name-level
  // (not true scope) shadowing — sufficient because pc-ui never both declares a
  // `Range` and means the DOM global in the same file.
  const localBindings = new Set();
  function collectBindings(node) {
    if (
      (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      localBindings.add(node.name.text);
    }
    if (ts.isImportSpecifier(node) && ts.isIdentifier(node.name)) localBindings.add(node.name.text);
    // `export { Range } from "./primitives.ts"` re-exports a module binding, not
    // the DOM global — the specifier name (and any `as` alias) is bound.
    if (ts.isExportSpecifier(node)) {
      if (ts.isIdentifier(node.name)) localBindings.add(node.name.text);
      if (node.propertyName && ts.isIdentifier(node.propertyName)) localBindings.add(node.propertyName.text);
    }
    if (ts.isImportClause(node) && node.name && ts.isIdentifier(node.name)) {
      localBindings.add(node.name.text);
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      localBindings.add(node.name.text);
    }
    ts.forEachChild(node, collectBindings);
  }
  collectBindings(sf);

  function walk(node) {
    // Banned global references (skip property names like obj.document).
    if (ts.isIdentifier(node) && BANNED.has(node.text)) {
      const isPropertyName =
        node.parent &&
        ts.isPropertyAccessExpression(node.parent) &&
        node.parent.name === node;
      const isMemberKey =
        node.parent &&
        (ts.isPropertyAssignment(node.parent) || ts.isPropertySignature(node.parent)) &&
        node.parent.name === node;
      const isBindingName =
        node.parent &&
        (ts.isParameter(node.parent) ||
          ts.isVariableDeclaration(node.parent) ||
          ts.isBindingElement(node.parent)) &&
        node.parent.name === node;
      // A JSX attribute NAME (`<Window document={…}>`) is part of the component's
      // prop API, not a reference to the DOM global — Window's document-window
      // config prop is legitimately named `document` (matching v1's manifest key).
      // The attribute VALUE expression is still walked, so `document={document}`
      // would still flag the value.
      const isJsxAttributeName =
        node.parent && ts.isJsxAttribute(node.parent) && node.parent.name === node;
      // Type-only references (`x: Node`, `<Node>`, `as Node`) are erased at
      // transpile and never reach the sandboxed runtime — only VALUE references
      // to DOM globals are dangerous.
      const isTypeRef = node.parent && ts.isTypeReferenceNode(node.parent);
      // A type-DECLARATION name that shadows a DOM global is also type-only —
      // erased at transpile, never a runtime value. The pc-ui jsx-runtime's
      // `JSX` namespace must declare members named `Element`/`IntrinsicElements`
      // (fixed names the TS JSX machinery looks up), and a type alias / interface
      // named `Element` is a declaration, not a reference to the DOM global.
      const isTypeDeclName =
        node.parent &&
        (ts.isTypeAliasDeclaration(node.parent) ||
          ts.isInterfaceDeclaration(node.parent)) &&
        node.parent.name === node;
      // A name locally bound in this file is the local binding, not the DOM
      // global (the pc-ui `Range` primitive shadows DOM `Range`).
      const isLocallyBound = localBindings.has(node.text);
      if (!isPropertyName && !isMemberKey && !isBindingName && !isJsxAttributeName && !isTypeRef && !isTypeDeclName && !isLocallyBound && !insideWebviewOnLoad(node)) {
        findings.push({
          file: filePath,
          line: lineOf(node),
          message: `banned DOM/network reference '${node.text}' in sandboxed code`,
        });
      }
    }

    // Type-level DOM ban — CONTRACT files only. A DOM type reference in the
    // agnostic platform interface is a real leak (a non-DOM backend can't
    // implement it) that the value-level ban above deliberately skips (type refs
    // erase). HARD-fail unless grandfathered (the de-DOM TODO list).
    if (
      contractScope &&
      ts.isTypeReferenceNode(node) &&
      ts.isIdentifier(node.typeName) &&
      CONTRACT_DOM_TYPES.has(node.typeName.text) &&
      !localBindings.has(node.typeName.text) &&
      !CONTRACT_DOM_GRANDFATHER.has(`${base}:${node.typeName.text}`)
    ) {
      findings.push({
        file: filePath,
        line: lineOf(node),
        message: `DOM type '${node.typeName.text}' in the platform CONTRACT — a non-DOM backend can't implement it; use an opaque handle / inert shape (Rect, scalars). De-DOM it (or grandfather pending the de-DOM).`,
      });
    }

    // onDragStart must be SYNCHRONOUS (spec §DragStart timing): the native
    // dragstart handler has to write effectAllowed/dropEffect through to the
    // DataTransfer DURING the event dispatch — an `async` handler returns a
    // promise and its body runs after the microtask drain, by which point the
    // browser has frozen the drag image and ignores late mutations. The type
    // comment documents this invariant; enforce it here. Flags an async arrow/
    // function expression that is the value of an `onDragStart` property
    // (object-literal prop or JSX attribute).
    const asyncDragStart =
      (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
      node.modifiers &&
      node.modifiers.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) &&
      node.parent &&
      ((ts.isPropertyAssignment(node.parent) &&
        node.parent.name &&
        node.parent.name.getText() === "onDragStart") ||
        (ts.isJsxAttribute(node.parent.parent ?? {}) &&
          ts.isJsxExpression(node.parent) &&
          node.parent.parent.name &&
          node.parent.parent.name.getText() === "onDragStart"));
    if (asyncDragStart) {
      findings.push({
        file: filePath,
        line: lineOf(node),
        message:
          "onDragStart must be synchronous — an async handler can't write effectAllowed/dropEffect during the dragstart dispatch",
      });
    }

    // Function constructor (eval-equivalent).
    if (
      (ts.isNewExpression(node) || ts.isCallExpression(node)) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "Function" &&
      !insideWebviewOnLoad(node)
    ) {
      findings.push({
        file: filePath,
        line: lineOf(node),
        message: "banned 'Function' constructor in sandboxed code",
      });
    }

    // Member / element access into a global object that reaches a banned name:
    // globalThis.document, self.fetch, top["indexedDB"], … (the bare-identifier
    // check above can't see these). SES seals them at runtime; this catches the
    // mistake at authoring time.
    const globalReach =
      (ts.isPropertyAccessExpression(node) &&
        ts.isIdentifier(node.expression) &&
        GLOBAL_OBJECTS.has(node.expression.text) &&
        GLOBAL_BANNED_MEMBERS.has(node.name.text) &&
        node.name.text) ||
      (ts.isElementAccessExpression(node) &&
        ts.isIdentifier(node.expression) &&
        GLOBAL_OBJECTS.has(node.expression.text) &&
        node.argumentExpression &&
        ts.isStringLiteral(node.argumentExpression) &&
        GLOBAL_BANNED_MEMBERS.has(node.argumentExpression.text) &&
        node.argumentExpression.text);
    if (globalReach && !insideWebviewOnLoad(node)) {
      findings.push({
        file: filePath,
        line: lineOf(node),
        message: `banned DOM/network access '${node.expression.text}.${globalReach}' in sandboxed code`,
      });
    }

    // Import allowlist (app files only) — static imports/exports AND dynamic
    // import() / require() (the dynamic forms bypass the declaration check).
    if (
      appScope &&
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const spec = node.moduleSpecifier.text;
      // Allowed: same-dir/subdir relative (./…), the SDK bare specifiers, or
      // an explicitly whitelisted absolute vendor path (ALLOWED_ABSOLUTE).
      // Rejected: parent-escaping relatives (../…), other absolute /js or
      // /vendor paths, and any other bare specifier (sibling apps, system).
      const ok = spec.startsWith("./") || ALLOWED_BARE.test(spec);
      if (!ok) {
        findings.push({
          file: filePath,
          line: lineOf(node),
          message: `app may only import pc-ui / pc-os/* / pc-os-widgets/* or same-dir siblings, not '${spec}'`,
        });
      }
    }
    if (appScope && ts.isCallExpression(node)) {
      const isDynImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
      if (
        (isDynImport || isRequire) &&
        node.arguments.length > 0 &&
        ts.isStringLiteral(node.arguments[0])
      ) {
        const spec = node.arguments[0].text;
        if (!(spec.startsWith("./") || ALLOWED_BARE.test(spec))) {
          findings.push({
            file: filePath,
            line: lineOf(node),
            message: `app may only ${isRequire ? "require" : "import()"} pc-ui / pc-os/* / pc-os-widgets/* or same-dir siblings, not '${spec}'`,
          });
        }
      }
    }

    ts.forEachChild(node, walk);
  }
  walk(sf);
  return findings;
}

// ───────────────────────────────────────────────────────────────────────────
// Project-rule scan.
//
//   (a) post-hoc-attrs    — `spec.attrs = …` / `x.attrs = …` stamping after a
//                           spec is built. HARD ERROR (gates the exit code):
//                           every site is migrated to declare data-*/aria- on the
//                           JSX element at construction (Box/Label/Input/Button +
//                           the data-* index-signature forwarding), so this can
//                           never recur.
//   (b) history-comment   — mistake/parity-debt comment markers ("was X",
//                           "(was ", "DEAD CSS", "Lessons-from-v1",
//                           "legacy path"). v1-narrative the rebuilt code
//                           shouldn't carry forward. REPORT MODE.
//   (c) adhoc-style-spread — an object literal in a STYLE context (var :StyleObject,
//                           `style`/`*Style` const, or a `style` JSX attr / prop)
//                           assembled from 3+ `...spread`s. Should be a recipe().
//                           REPORT MODE.
//   (d) cb-px-classname   — a `cb-*` / `px-*` string literal used as a `class` /
//                           `className` value in a pc-ui(.tsx) widget. v2 styling
//                           is emotion + data-* hooks, never legacy classnames.
//                           (Comments and Icon glyph-NAMES like "px-folder" are
//                           NOT flagged — only real class values.) REPORT MODE.
// ───────────────────────────────────────────────────────────────────────────

// v2 source the project rules apply to (skip declarations, tests, and the
// SES negative-test fixture — none are convention-bearing app/widget source).
function isProjectRuleFile(file) {
  const f = file.split(sep).join("/");
  if (f.endsWith(".d.ts")) return false;
  if (isTestFile(f)) return false;
  if (f.includes("hello-evil/")) return false;
  return (
    f.includes("js/apps/") ||
    f.includes("js/test-apps/") ||
    f.includes("js/chrome/") ||
    f.includes("js/ui/") ||
    // Migrated renderer + capabilities follow the project rules; the boot bridge
    // and host-realm chrome pending compartment rewrite (chrome-host) do not.
    f.includes("js/runtime/renderer/") ||
    f.includes("js/runtime/capabilities/")
  );
}
// Rule (d) is scoped to the widget tree only (the inert pc-ui widgets + their
// host renderer realizers).
function isPcUiWidgetFile(file) {
  const f = file.split(sep).join("/");
  return (
    f.endsWith(".tsx") &&
    (f.includes("js/ui/") || f.includes("js/runtime/renderer/"))
  );
}

// Markers (b) — matched against COMMENT text only (so prose in a string literal
// or a legit identifier never trips it). The bare "was <word>" form is the
// v1-narrative tell ("X was Y", "(was Z)"); the rest are fixed phrases.
const HISTORY_MARKERS = [
  { re: /\bdead css\b/i, label: '"DEAD CSS"' },
  { re: /lessons-from-v1/i, label: '"Lessons-from-v1"' },
  { re: /\(was\s/i, label: '"(was "' },
  { re: /\blegacy path\b/i, label: '"legacy path"' },
  { re: /\bwas\s+[A-Za-z]/i, label: '"was X"' },
];

// Does this object-literal node sit in a STYLE context? (rule c)
function isStyleContext(node, sf) {
  const p = node.parent;
  if (!p) return false;
  // const style: StyleObject = { … }  /  const fooStyle = { … }
  if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) {
    if (p.type && p.type.getText(sf).includes("StyleObject")) return true;
    if (/style$/i.test(p.name.text)) return true;
  }
  // <El style={{ … }}>
  if (ts.isJsxExpression(p) && p.parent && ts.isJsxAttribute(p.parent)) {
    return p.parent.name.getText() === "style";
  }
  // { style: { … } }
  if (ts.isPropertyAssignment(p) && p.name && p.name.getText() === "style") return true;
  // (… as StyleObject)
  if (ts.isAsExpression(p) && p.type && p.type.getText(sf).includes("StyleObject")) return true;
  return false;
}

// Is `str` (a StringLiteral / first template span text) a class value? I.e. the
// value of a `class`/`className` JSX attribute or object property. (rule d)
function isClassValue(node) {
  const p = node.parent;
  if (!p) return false;
  // class="cb-x" / className="px-y"
  if (ts.isJsxAttribute(p) && p.name && /^class(Name)?$/.test(p.name.getText())) return true;
  // class={"cb-x"} / className={"px-y"}
  if (
    ts.isJsxExpression(p) &&
    p.parent &&
    ts.isJsxAttribute(p.parent) &&
    /^class(Name)?$/.test(p.parent.name.getText())
  ) {
    return true;
  }
  // { class: "cb-x" } / { className: "px-y" }
  if (ts.isPropertyAssignment(p) && p.name && /^class(Name)?$/.test(p.name.getText())) return true;
  return false;
}

// post-hoc-attrs is a HARD rule (gates the exit code); the rest stay report-only.
const HARD_PROJECT_RULES = new Set(["post-hoc-attrs"]);
const REPORT_PROJECT_RULES = ["history-comment", "adhoc-style-spread", "cb-px-classname"];

// Returns { rule, file, line, message }[] — all report-only.
export function projectRuleScan(code, filePath) {
  if (!isProjectRuleFile(filePath)) return [];
  const findings = [];
  const sf = ts.createSourceFile(
    filePath,
    code,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ true,
    filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  if (sf.parseDiagnostics && sf.parseDiagnostics.length > 0) return []; // lintSource already reports the parse failure
  const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const pcUiWidget = isPcUiWidgetFile(filePath);

  function walk(node) {
    // (a) post-hoc-attrs: `<anything>.attrs = …` assignment.
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === "attrs"
    ) {
      findings.push({
        rule: "post-hoc-attrs",
        file: filePath,
        line: lineOf(node),
        message: `post-hoc spec stamping '${node.left.getText(sf)} = …' — declare attrs on the spec at construction`,
      });
    }

    // (c) adhoc-style-spread: object literal in a style context with 3+ spreads.
    if (ts.isObjectLiteralExpression(node)) {
      const spreads = node.properties.filter((p) => ts.isSpreadAssignment(p)).length;
      if (spreads >= 3 && isStyleContext(node, sf)) {
        findings.push({
          rule: "adhoc-style-spread",
          file: filePath,
          line: lineOf(node),
          message: `ad-hoc style assembled from ${spreads} spreads — factor into a recipe()`,
        });
      }
    }

    // (d) cb-px-classname: a cb-*/px- string used as a class value (pc-ui widgets).
    if (pcUiWidget && ts.isStringLiteral(node) && /^(cb-|px-)[a-z]/.test(node.text) && isClassValue(node)) {
      findings.push({
        rule: "cb-px-classname",
        file: filePath,
        line: lineOf(node),
        message: `legacy classname '${node.text}' — v2 styling uses emotion + data-* hooks, not cb-*/px- classes`,
      });
    }

    ts.forEachChild(node, walk);
  }
  walk(sf);

  // (b) history-comment: scan COMMENT ranges (leading + trailing) across the
  // file text. Walking comments via the scanner avoids matching prose inside
  // string literals or identifiers. Each comment is matched once per marker.
  const seen = new Set();
  const scanComments = (ranges) => {
    if (!ranges) return;
    for (const r of ranges) {
      const key = `${r.pos}:${r.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const text = code.slice(r.pos, r.end);
      const line = sf.getLineAndCharacterOfPosition(r.pos).line + 1;
      for (const m of HISTORY_MARKERS) {
        if (m.re.test(text)) {
          findings.push({
            rule: "history-comment",
            file: filePath,
            line,
            message: `history/mistake comment marker ${m.label} — rebuilt v2 code should not carry v1 narrative`,
          });
          break; // one finding per comment is enough signal
        }
      }
    }
  };
  // Visit every node and read the comment ranges attached around it.
  const collectComments = (node) => {
    scanComments(ts.getLeadingCommentRanges(code, node.getFullStart()));
    scanComments(ts.getTrailingCommentRanges(code, node.end));
    ts.forEachChild(node, collectComments);
  };
  collectComments(sf);

  return findings;
}

function collect(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) collect(p, out);
    else if ((p.endsWith(".ts") || p.endsWith(".tsx")) && !p.endsWith(".d.ts")) out.push(p);
  }
}

function main() {
  const root = process.cwd();
  // js/runtime/** is exempt from the DOM ban (the host realm) but the
  // project-rule REPORT covers it too — collect the full v2 tree once and let
  // each pass apply its own scope filter (isScopedFile / isProjectRuleFile).
  const files = [];
  // js/platform is collected too so the CONTRACT is actually linted (isScopedFile
  // keeps only js/platform/contract.ts; the DOM-backend impl files are filtered out).
  for (const d of ["js/apps", "js/test-apps", "js/chrome", "js/ui", "js/runtime", "js/platform"]) {
    collect(join(root, d), files);
  }

  // ── Pass 1: DOM ban + import allowlist + the HARD project rules (post-hoc-
  //    attrs) — exit 1 on any finding. ──
  let total = 0;
  // ── Pass 2: report-only project-rule conventions (never affect exit). ──
  const ruleCounts = Object.fromEntries(REPORT_PROJECT_RULES.map((r) => [r, 0]));
  const ruleLines = [];

  for (const file of files) {
    const rel = relative(root, file);
    const code = readFileSync(file, "utf8");

    for (const f of lintSource(code, rel)) {
      total++;
      console.error(`${f.file}:${f.line}  ${f.message}`);
    }

    for (const f of projectRuleScan(code, rel)) {
      if (HARD_PROJECT_RULES.has(f.rule)) {
        total++;
        console.error(`${f.file}:${f.line}  [${f.rule}] ${f.message}`);
        continue;
      }
      ruleCounts[f.rule]++;
      ruleLines.push(`  [${f.rule}] ${f.file}:${f.line}  ${f.message}`);
    }
  }

  // Report block (stdout — informational, gate-independent).
  const ruleTotal = Object.values(ruleCounts).reduce((a, b) => a + b, 0);
  console.log(`\nlint-dom-ban: project-rule report (REPORT MODE — not gating)`);
  for (const r of REPORT_PROJECT_RULES) console.log(`  ${r}: ${ruleCounts[r]}`);
  console.log(`  total: ${ruleTotal}`);
  if (ruleLines.length) {
    console.log("");
    for (const l of ruleLines) console.log(l);
  }

  // Exit code is governed by the hard DOM-ban pass + the hard project rules.
  if (total) {
    console.error(`\nlint-dom-ban: ${total} finding(s)`);
    process.exit(1);
  }
  console.log("\nlint-dom-ban: clean");
}

if (import.meta.main) main();
