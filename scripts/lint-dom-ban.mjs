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
]);

// Files where the DOM ban applies (sandboxed realm). System + DOM-host libs are
// exempt: js/system/** is the host realm; js/lib/pc-ui-dom/** owns the one DOM
// seam the renderer needs.
function isScopedFile(file) {
  const f = file.split(sep).join("/");
  if (f.includes("/pc-ui-dom/")) return false;
  return (
    f.includes("js/apps/") ||
    f.includes("js/lib/pc-ui/") ||
    f.includes("js/lib/pc-os/") ||
    f.includes("js/lib/pc-os-widgets/")
  );
}
function isAppFile(file) {
  return file.split(sep).join("/").includes("js/apps/");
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

const ALLOWED_BARE = /^(pc-ui|pc-os|pc-os-widgets)(\/.*)?$/;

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
  const appScope = isAppFile(filePath);

  const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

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
      // Type-only references (`x: Node`, `<Node>`, `as Node`) are erased at
      // transpile and never reach the sandboxed runtime — only VALUE references
      // to DOM globals are dangerous.
      const isTypeRef = node.parent && ts.isTypeReferenceNode(node.parent);
      if (!isPropertyName && !isMemberKey && !isBindingName && !isTypeRef && !insideWebviewOnLoad(node)) {
        findings.push({
          file: filePath,
          line: lineOf(node),
          message: `banned DOM/network reference '${node.text}' in sandboxed code`,
        });
      }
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

    // Import allowlist (app files only).
    if (
      appScope &&
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const spec = node.moduleSpecifier.text;
      // Allowed: same-dir/subdir relative (./…) or the SDK bare specifiers.
      // Rejected: parent-escaping relatives (../…), absolute /js or /vendor,
      // and any other bare specifier (sibling apps, system, vendor).
      const ok = spec.startsWith("./") || ALLOWED_BARE.test(spec);
      if (!ok) {
        findings.push({
          file: filePath,
          line: lineOf(node),
          message: `app may only import pc-ui / pc-os/* / pc-os-widgets/* or same-dir siblings, not '${spec}'`,
        });
      }
    }

    ts.forEachChild(node, walk);
  }
  walk(sf);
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
  const files = [];
  for (const d of ["js/apps", "js/lib/pc-ui", "js/lib/pc-os", "js/lib/pc-os-widgets"]) {
    collect(join(root, d), files);
  }
  let total = 0;
  for (const file of files) {
    const rel = relative(root, file);
    const findings = lintSource(readFileSync(file, "utf8"), rel);
    for (const f of findings) {
      total++;
      console.error(`${f.file}:${f.line}  ${f.message}`);
    }
  }
  if (total) {
    console.error(`\nlint-dom-ban: ${total} finding(s)`);
    process.exit(1);
  }
  console.log("lint-dom-ban: clean");
}

if (import.meta.main) main();
