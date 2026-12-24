// #1264: desktop CSS and DOM styling are private to the DOM backend.
// Vendor adapters are explicitly deferred for separate handling. Within the
// checked scope, content exclusions permit literals, never desktop DOM operations.
import ts from "typescript-api";
import { readdirSync, readFileSync } from "node:fs";
import { resolve, relative } from "node:path";

export const DOM_BACKEND = "sdk/platform/renderer/dom/";
export const DEFERRED_VENDOR_ADAPTERS = "sdk/platform/vendors/";
export const CONTENT_SOURCES = new Map([
  ["apps/omnia/content.ts", "HtmlView-isolated encyclopedia article styles"],
  ["apps/omnia/sections.ts", "Dictionary article markup passed to isolated HtmlView"],
  ["apps/omnia/store.ts", "Encyclopedia contents document passed to isolated HtmlView"],
  ["apps/surf/store.ts", "Surf WebView documents (about and error pages)"],
  ["apps/page/export.ts", "Serialized HTML file export, not desktop chrome"],
  ["sdk/gui/internal/web-access.ts", "The document a WebView shows in place of a refused page"],
  ["sdk/std/internal/markdown-source.ts", "Standalone Markdown/HTML reader documents"],
  ["sdk/platform/native/web-document-host.ts", "Isolated HTTP web document font assets"],
  ["sdk/system/web/internal/directory-page.ts", "HTTP directory response document"],
  ["shell/system-defaults.ts", "Seeded user website document"],
]);

const OPERATIONS = new Set([
  "classList",
  "querySelector",
  "querySelectorAll",
  "closest",
  "getElementsByClassName",
  "getComputedStyle",
  "computedStyleMap",
  "getBoundingClientRect",
  "getClientRects",
  "adoptedStyleSheets",
  "styleSheets",
  "ResizeObserver",
  "CSSStyleSheet",
  "CSSStyleDeclaration",
  "CSSStyleRule",
  "CSSImportRule",
  "insertRule",
  "deleteRule",
  "replaceSync",
  "createStyleSheetResource",
  "registerStyleRule",
  "adoptStyleSheetResources",
  "importCss",
  "styleRule",
  "styleKeyframes",
]);
const DOM_MEMBERS = new Set([
  "style",
  "className",
  "matches",
  "animate",
  "getAnimations",
  "offsetWidth",
  "offsetHeight",
  "offsetLeft",
  "offsetTop",
  "clientWidth",
  "clientHeight",
  "scrollWidth",
  "scrollHeight",
  "setProperty",
  "removeProperty",
]);
const STYLE_PROPERTIES = new Set([
  "cssText",
  "display",
  "visibility",
  "position",
  "width",
  "height",
  "left",
  "right",
  "top",
  "bottom",
  "color",
  "background",
  "backgroundColor",
  "fontFamily",
  "fontSize",
  "transform",
  "opacity",
  "zIndex",
  "cursor",
  "setProperty",
  "removeProperty",
]);
const CODE = /\.[cm]?[jt]sx?$/;
const TEST = /\.(?:test|spec|fixture)\.[cm]?[jt]sx?$|(?:^|\/)fixtures\//;

/** @param {string} root @returns {string[]} */
export function productionFiles(root) {
  /** @type {string[]} */
  const files = [];
  /** @param {string} directory */
  const walk = (directory) => {
    for (const entry of readdirSync(resolve(root, directory), { withFileTypes: true })) {
      const path = directory ? `${directory}/${entry.name}` : entry.name;
      if (
        directory === "scripts" &&
        entry.name !== "native" &&
        entry.name !== "build-theme-colors.mjs"
      )
        continue;
      if (entry.isDirectory()) {
        if (
          entry.name.startsWith(".") ||
          // research/ holds standalone investigation tooling and its static
          // reports (world-census); like docs/ and blog/ it never loads in the desktop.
          ["node_modules", "vendor", "docs", "blog", "research"].includes(entry.name)
        )
          continue;
        if (path === "sdk/wren/generated") continue;
        walk(path);
      } else if (
        entry.isFile() &&
        !TEST.test(path) &&
        !path.endsWith(".d.ts") &&
        (CODE.test(path) || /\.(?:css|html)$/.test(path))
      )
        files.push(path);
    }
  };
  walk("");
  return files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Scanner also works without a checker for negative fixtures. */
/** @param {string} path @param {ts.SourceFile} source @param {ts.TypeChecker} [checker] @returns {{path:string,line:number,reason:string}[]} */
export function cssViolations(path, source, checker) {
  if (path.startsWith(DOM_BACKEND)) return [];
  // User-requested scope: preserve these integrations, including their current
  // CSS/DOM code. Their styling remains inventoried, but is not migrated here.
  if (path.startsWith(DEFERRED_VENDOR_ADAPTERS)) return [];
  // Independently opened diagnostic page, never imported by desktop boot.
  if (path === "tracker-check.html") return [];
  // A web page the system ships in /System/Web, rendered by Surf's Gecko engine.
  if (path === "web/welcome-to-yorenet.html") return [];
  /** @type {{path:string,line:number,reason:string}[]} */
  const failures = [];
  /** @param {ts.Node} node @param {string} reason */
  const add = (node, reason) => {
    failures.push({
      path,
      line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      reason,
    });
  };
  if (path.endsWith(".css")) return [{ path, line: 1, reason: "stylesheet outside DOM backend" }];
  if (path.endsWith(".html")) {
    const html = source.text.replace(/<!--[\s\S]*?-->/g, "");
    if (/<style\b|\b(?:style|class)\s*=/i.test(html))
      failures.push({ path, line: 1, reason: "inline HTML styling outside DOM backend" });
    /** @param {string} tag @param {string} name */
    const attribute = (tag, name) => {
      const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(
        tag,
      );
      return match?.[1] ?? match?.[2] ?? match?.[3];
    };
    for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
      if (!attribute(match[0], "rel")?.toLowerCase().split(/\s+/).includes("stylesheet")) continue;
      const href = attribute(match[0], "href");
      if (!href?.startsWith(DOM_BACKEND))
        failures.push({ path, line: 1, reason: "entry point loads styling outside DOM backend" });
    }
    for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
      failures.push(
        ...cssViolations(
          path + ".js",
          ts.createSourceFile(path + ".js", match[1], ts.ScriptTarget.Latest, true),
        ),
      );
    }
    return failures;
  }
  /** @param {ts.Identifier | ts.PrivateIdentifier} node */
  const isDom = (node) => {
    if (!checker) return true;
    const symbol = checker.getSymbolAtLocation(node);
    return (
      symbol?.declarations?.some(
        (declaration) =>
          /(?:^|\/)lib\.dom(?:\.iterable)?\.d\.ts$/.test(declaration.getSourceFile().fileName) &&
          !(
            node.text === "matches" &&
            ts.isInterfaceDeclaration(declaration.parent) &&
            declaration.parent.name.text === "MediaQueryList"
          ),
      ) ?? false
    );
  };
  /** @param {ts.Node} node */
  const literal = (node) =>
    ts.isStringLiteralLike(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node);
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (
      ts.isJsxAttribute(node) &&
      ["style", "class", "className"].includes(node.name.getText(source))
    )
      add(node, "JSX styling attribute");
    if (ts.isPropertyAccessExpression(node)) {
      const name = node.name.text;
      if (OPERATIONS.has(name) || (DOM_MEMBERS.has(name) && isDom(node.name)))
        add(node, `DOM styling operation: ${name}`);
      // Also reject untyped/aliased element.style.foo and bracket access.
      if (
        STYLE_PROPERTIES.has(name) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "style"
      )
        add(node, `style property: ${name}`);
    } else if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression)
    ) {
      const name = node.argumentExpression.text;
      if (OPERATIONS.has(name) || DOM_MEMBERS.has(name))
        add(node, `DOM styling element access: ${name}`);
    } else if (
      ts.isIdentifier(node) &&
      !ts.isPropertyAccessExpression(node.parent) &&
      OPERATIONS.has(node.text)
    )
      add(node, `DOM styling dependency: ${node.text}`);
    if (ts.isCallExpression(node)) {
      const name = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : "";
      const first = node.arguments.at(0);
      if (first && ts.isStringLiteralLike(first)) {
        if (name === "createElement" && ["style", "link"].includes(first.text))
          add(node, "stylesheet injection");
        if (
          name === "setAttribute" &&
          ["style", "class", "data-accent", "data-theme", "data-color-scheme"].includes(first.text)
        )
          add(node, "styling attribute");
      }
    }
    if (literal(node) && !CONTENT_SOURCES.has(path)) {
      if (/^(?:calc|env)\(/.test(node.text.trim()))
        add(node, "CSS length expression; use semantic length constructors");
      if (
        /<style\b|\bstyle\s*=|<[a-z][^>]*\bclass\s*=|var\(--|@(?:media|keyframes|font-face)\b/.test(
          node.text,
        )
      )
        add(node, "CSS literal outside DOM backend");
      if (/\.css(?:[?#].*)?$/.test(node.text))
        add(node, "stylesheet reference outside DOM backend");
      if (
        /(?:[.#:][\w-]+|\b(?:body|html|button|input))[\w\s.#:>+~*[\]="'-]*\{\s*(?:color|background(?:-color)?|display|position|font(?:-size|-family)?|padding|margin|width|height|border)\s*:/.test(
          node.text,
        )
      )
        add(node, "CSS rule outside DOM backend");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return failures;
}

/** @param {string} root */
export function checkCssBoundary(root) {
  const files = productionFiles(root);
  const config = ts.readConfigFile(resolve(root, "tsconfig.json"), (path) => ts.sys.readFile(path));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const program = ts.createProgram(
    files.filter((p) => CODE.test(p)).map((p) => resolve(root, p)),
    parsed.options,
  );
  const checker = program.getTypeChecker();
  return files.flatMap((path) => {
    const filename = resolve(root, path);
    const source =
      program.getSourceFile(filename) ??
      ts.createSourceFile(path, readFileSync(filename, "utf8"), ts.ScriptTarget.Latest, true);
    return cssViolations(relative(root, filename), source, checker);
  });
}

if (import.meta.main) {
  const failures = checkCssBoundary(process.cwd());
  for (const failure of failures)
    console.error(`${failure.path}:${String(failure.line)}: ${failure.reason}`);
  if (failures.length) process.exitCode = 1;
  else console.log("✓ DOM CSS boundary: checked scope clean; sdk/platform/vendors/ deferred.");
}
