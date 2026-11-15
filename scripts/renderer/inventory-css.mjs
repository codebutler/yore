/** @import * as TypescriptApiTypes from "typescript-api" */
// Source audit for #1264. Candidates require ownership review: e.g. a chat
// message's `style` is data, whereas an element's `style` is DOM presentation.
import ts from "typescript-api";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, posix } from "node:path";
import {
  DOM_BACKEND,
  DEFERRED_VENDOR_ADAPTERS,
  CONTENT_SOURCES,
  productionFiles,
} from "../check-dom-css-boundary.mjs";

/** @type {Map<string,string>} */
const MEMBERS = new Map([
  ...["style", "cssText", "setProperty", "removeProperty"].map((s) => [s, "style-property"]),
  ...["classList", "className", "classNames", "windowClass"].map((s) => [s, "class-policy"]),
  ...["querySelector", "querySelectorAll", "matches", "closest", "getElementsByClassName"].map(
    (s) => [s, "selector"],
  ),
  ...["getComputedStyle", "computedStyleMap"].map((s) => [s, "computed-style"]),
  ...[
    "getBoundingClientRect",
    "getClientRects",
    "offsetWidth",
    "offsetHeight",
    "offsetLeft",
    "offsetTop",
    "clientWidth",
    "clientHeight",
    "scrollWidth",
    "scrollHeight",
    "ResizeObserver",
  ].map((s) => [s, "dom-measurement"]),
  ...[
    "CSSStyleSheet",
    "adoptedStyleSheets",
    "styleSheets",
    "insertRule",
    "deleteRule",
    "replaceSync",
    "createStyleSheetResource",
    "adoptStyleSheetResources",
    "registerStyleRule",
    "styleRule",
    "styleKeyframes",
    "importCss",
  ].map((s) => [s, "stylesheet"]),
  ...["innerHTML", "outerHTML", "insertAdjacentHTML"].map((s) => [s, "markup-sink"]),
]);

/** Syntax inventory, deliberately not a proof of DOM types or CSS validity.
 * @param {string} path
 * @param {string} text
 * @returns {Record<string, number[]>} */
export function auditSource(path, text) {
  /** @type {Map<string, Set<number>>} */
  const findings = new Map();
  /** @param {string} kind
   * @param {number} offset */
  const add = (kind, offset) => {
    const line = text.slice(0, offset).split("\n").length;
    const lines = findings.get(kind) ?? new Set();
    lines.add(line);
    findings.set(kind, lines);
  };
  /** @param {string} value
   * @param {number} offset */
  const strings = (value, offset) => {
    /** @type {[string,RegExp][]} */
    const patterns = [
      ["inline-markup-style", /<style\b|\bstyle\s*=/i],
      ["stylesheet-reference", /(?:[\w./-]+\.css\b)|<link\b[^>]*\bstylesheet\b/i],
      ["css-value", /var\(--|\b(?:calc|env)\(|@(?:media|keyframes|import|font-face)\b/],
      ["css-rule", /(?:[.#:][\w-]+|\b(?:body|html|button|input))[^{}\n]*\{[^{}]*(?:[\w-]+\s*:)/],
    ];
    for (const [kind, pattern] of patterns) {
      if (pattern.test(value)) add(kind, offset);
    }
  };
  if (path.endsWith(".css")) {
    add("stylesheet-file", 0);
    return Object.fromEntries([...findings].map(([kind, lines]) => [kind, [...lines]]));
  }
  if (path.endsWith(".html")) {
    // HTML is audited separately from JS so attributes are not parsed as TS.
    const html = text.replace(/<!--[\s\S]*?-->/g, (s) => s.replace(/[^\n]/g, " "));
    for (const match of html.matchAll(/<style\b|\bstyle\s*=|<link\b[^>]*\bstylesheet\b/gi))
      add(
        match[0].toLowerCase().startsWith("<link") ? "stylesheet-reference" : "inline-markup-style",
        match.index,
      );
    for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
      const body = match[1];
      const offset = match.index + match[0].indexOf(">") + 1;
      const firstLine = text.slice(0, offset).split("\n").length - 1;
      for (const [kind, lines] of Object.entries(auditSource("inline.js", body))) {
        const combined = findings.get(kind) ?? new Set();
        for (const line of lines) combined.add(firstLine + line);
        findings.set(kind, combined);
      }
    }
  } else {
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    /** @param {TypescriptApiTypes.Node} node */
    const visit = (node) => {
      if (ts.isPropertyAccessExpression(node)) {
        const kind = MEMBERS.get(node.name.text);
        if (kind) add(kind, node.getStart(source));
      } else if (
        ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression)
      ) {
        const kind = MEMBERS.get(node.argumentExpression.text);
        if (kind) add(kind, node.getStart(source));
      } else if (
        ts.isIdentifier(node) &&
        MEMBERS.has(node.text) &&
        !ts.isPropertyAccessExpression(node.parent)
      ) {
        add(MEMBERS.get(node.text), node.getStart(source));
      }
      if (ts.isCallExpression(node)) {
        const name = ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.text
          : "";
        const first = node.arguments.at(0);
        if (first && ts.isStringLiteralLike(first)) {
          if (name === "createElement" && first.text === "style")
            add("stylesheet", node.getStart(source));
          if (name === "setAttribute" && ["style", "class"].includes(first.text))
            add(first.text === "style" ? "style-property" : "class-policy", node.getStart(source));
        }
      }
      if (
        ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)
      )
        strings(node.text, node.getStart(source));
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return Object.fromEntries(
    [...findings]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([kind, lines]) => [kind, [...lines].sort((a, b) => a - b)]),
  );
}

/** @param {string} root */
export function inventory(root) {
  const paths = execFileSync("git", ["ls-files", "--cached", "-z"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter((path) => path && existsSync(resolve(root, path)))
    .sort();
  const sourcePaths = [...new Set([...paths, ...productionFiles(root)])]
    .filter(
      (p) =>
        !p.startsWith("vendor/") && !p.startsWith(".") && /\.(?:[cm]?[jt]sx?|html|css)$/.test(p),
    )
    .sort();
  const sources = new Map(sourcePaths.map((p) => [p, readFileSync(resolve(root, p), "utf8")]));
  /** @type {Map<string,Set<string>>} */
  const incoming = new Map();
  for (const [consumer, content] of sources) {
    if (consumer.startsWith("vendor/")) continue;
    /** @param {string} specifier */
    const reference = (specifier) => {
      if (!specifier.startsWith(".") && !specifier.startsWith("/")) return;
      const target = posix.normalize(
        specifier.startsWith("/")
          ? specifier.slice(1)
          : posix.join(posix.dirname(consumer), specifier),
      );
      if (!sources.has(target)) return;
      const consumers = incoming.get(target) ?? new Set();
      consumers.add(consumer);
      incoming.set(target, consumers);
    };
    const source = ts.createSourceFile(consumer, content, ts.ScriptTarget.Latest, true);
    /** @param {TypescriptApiTypes.Node} node */
    const visit = (node) => {
      if (ts.isStringLiteralLike(node)) reference(node.text);
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (/\.(?:css|html)$/.test(consumer)) {
      for (const match of content.matchAll(/(?:@import\s*|(?:src|href)=)["']([^"']+)["']/g))
        reference(
          (match[1] ?? "").startsWith(".") || (match[1] ?? "").startsWith("/")
            ? match[1]
            : "./" + (match[1] ?? ""),
        );
    }
  }
  const production = new Set(productionFiles(root));
  const rows = [];
  for (const [path, source] of sources) {
    if (!production.has(path)) continue;
    const findings = auditSource(path, source);
    if (!Object.keys(findings).length && !path.startsWith(DOM_BACKEND)) continue;
    const owner = path.startsWith(DOM_BACKEND)
      ? "dom-backend"
      : path.startsWith(DEFERRED_VENDOR_ADAPTERS)
        ? "deferred-vendor-adapter"
        : CONTENT_SOURCES.has(path)
          ? "isolated-document"
          : path.endsWith(".html")
            ? "entry-or-isolated-page"
            : "shared-policy-or-data";
    rows.push({ path, owner, findings, literalConsumers: [...(incoming.get(path) ?? [])].sort() });
  }
  return {
    schema: 1,
    scanner:
      "Production syntax inventory, including semantic names that are not DOM operations. literalConsumers resolve exact relative/rooted string references, including tests, but do not prove computed runtime edges. See docs/dom-css-boundary.md for reviewed ownership and exclusions; the separate typed CI gate enforces the boundary.",
    rows,
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== "--out")
    throw new Error("Usage: bun scripts/renderer/inventory-css.mjs --out <report.json>");
  const report = inventory(process.cwd());
  writeFileSync(resolve(args[1]), JSON.stringify(report, null, 2) + "\n");
  console.log(
    `Inventoried ${String(report.rows.length)} source paths; review candidates in ${String(args[1])}`,
  );
}
