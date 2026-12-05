/** @import * as TypescriptApiTypes from "typescript-api" */
import ts from "typescript-api";
import { readFileSync, existsSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

/** @typedef {{typeOnly?: boolean, specifier?: string}} Dependency */
/** Trace all literal dependency forms, including type-only edges.
 * @param {{root: string, entries: string[], forbidden?: (name: string, dependency: Dependency) => boolean, trusted?: (name: string, dependency: Dependency) => boolean, traverseTypeOnly?: boolean}} options */
export function inspectImportGraph({
  root,
  entries,
  forbidden = () => false,
  trusted = () => false,
  traverseTypeOnly = true,
}) {
  /** @type {Set<string>} */
  const visited = new Set();
  /** @type {Map<string, string[]>} */
  const failing = new Map();
  /** @type {string[]} */
  const failures = [];
  /** @type {{from:string,line:number,specifier:string,to:string,typeOnly:boolean}[]} */
  const edges = [];
  /** @param {string} location */
  const fileOf = (location) => location.slice(0, location.lastIndexOf(":"));
  // Remember, per file on a failing chain, the tail of that chain from the
  // file onward, so a later chain that reaches the file after it was visited
  // is still reported — otherwise which entry wins depends on readdir order.
  /** @param {string[]} chain
   * @param {string} tail */
  const rememberFailing = (chain, tail) => {
    for (let i = 0; i < chain.length; i++) {
      const key = fileOf(chain[i]);
      const list = failing.get(key) ?? [];
      list.push(`${chain.slice(i).join(" -> ")}${tail}`);
      failing.set(key, list);
    }
  };
  const options = {
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowJs: true,
    allowImportingTsExtensions: true,
  };
  /** @param {string} file
   * @param {string[]} chain
   * @param {Dependency} [dependency] */
  const visit = (file, chain, dependency = {}) => {
    const name = relative(root, file).replaceAll("\\", "/");
    if (forbidden(name, dependency)) {
      failures.push(`${chain.join(" -> ")}: forbidden dependency ${name}`);
      rememberFailing(chain, `: forbidden dependency ${name}`);
      return;
    }
    if (visited.has(file)) {
      for (const tail of failing.get(name) ?? [])
        failures.push(chain.length ? `${chain.join(" -> ")} -> ${tail}` : tail);
      return;
    }
    visited.add(file);
    if (!existsSync(file)) {
      failures.push(`${chain.join(" -> ")}: missing ${name}`);
      return;
    }
    if (trusted(name, dependency)) return;
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    if (
      "parseDiagnostics" in source &&
      Array.isArray(source.parseDiagnostics) &&
      source.parseDiagnostics.length
    ) {
      failures.push(`${name}: invalid syntax`);
      return;
    }
    /** @param {string | null} specifier
     * @param {TypescriptApiTypes.Node} node
     * @param {boolean} [typeOnly] */
    const edge = (specifier, node, typeOnly = false) => {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      const location = `${name}:${String(line)}`;
      if (!specifier) {
        failures.push(`${location}: computed dependency cannot be audited`);
        return;
      }
      const resolved = ts.resolveModuleName(specifier, file, options, ts.sys).resolvedModule
        ?.resolvedFileName;
      // Literal .ts imports resolve directly; root-relative URLs refer to the served tree.
      const target = specifier.startsWith("/") ? resolve(root, `.${specifier}`) : resolved;
      if (!target) {
        failures.push(`${location}: unresolved dependency ${specifier}`);
        return;
      }
      const destination = relative(root, target).replaceAll("\\", "/");
      edges.push({ from: name, line, specifier, to: destination, typeOnly });
      if (!typeOnly || traverseTypeOnly)
        visit(resolve(target), [...chain, location], { typeOnly, specifier });
      if (!typeOnly && specifier.startsWith(".")) {
        const runtime = resolve(dirname(file), specifier);
        if (runtime !== resolve(target) && existsSync(runtime))
          visit(runtime, [...chain, location], { typeOnly: false, specifier });
      }
    };
    /** @param {TypescriptApiTypes.Node | undefined} node */
    const literal = (node) => (node && ts.isStringLiteralLike(node) ? node.text : null);
    /** A dynamic import's module: a literal, or a module URL named relative
     *  to this module (`new URL("./x.ts?retry=1", import.meta.url)`, or its
     *  `.href`), whose query and hash do not change the file.
     * @param {TypescriptApiTypes.Node | undefined} node */
    const importTarget = (node) => {
      if (
        node &&
        ts.isPropertyAccessExpression(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === "href"
      )
        node = node.expression;
      if (
        node &&
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "URL" &&
        node.arguments?.length === 2 &&
        ts.isPropertyAccessExpression(node.arguments[1]) &&
        ts.isMetaProperty(node.arguments[1].expression) &&
        node.arguments[1].expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
        node.arguments[1].name.text === "url"
      ) {
        const relative = literal(node.arguments[0]);
        return relative?.startsWith(".") ? relative.replace(/[?#].*$/, "") : null;
      }
      return literal(node);
    };
    /** @param {TypescriptApiTypes.Node} node */
    const walk = (node) => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier)
        edge(
          literal(node.moduleSpecifier),
          node,
          ts.isImportDeclaration(node)
            ? !!node.importClause &&
                (node.importClause.phaseModifier === ts.SyntaxKind.TypeKeyword ||
                  (!node.importClause.name &&
                    !!node.importClause.namedBindings &&
                    ts.isNamedImports(node.importClause.namedBindings) &&
                    node.importClause.namedBindings.elements.length > 0 &&
                    node.importClause.namedBindings.elements.every(
                      (element) => element.isTypeOnly,
                    )))
            : node.isTypeOnly ||
                (!!node.exportClause &&
                  ts.isNamedExports(node.exportClause) &&
                  node.exportClause.elements.length > 0 &&
                  node.exportClause.elements.every((element) => element.isTypeOnly)),
        );
      else if (ts.isImportTypeNode(node))
        edge(
          ts.isLiteralTypeNode(node.argument) ? literal(node.argument.literal) : null,
          node,
          true,
        );
      else if (
        ts.isImportEqualsDeclaration(node) &&
        ts.isExternalModuleReference(node.moduleReference)
      )
        edge(literal(node.moduleReference.expression), node, node.isTypeOnly);
      else if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === "require"))
      )
        edge(
          node.expression.kind === ts.SyntaxKind.ImportKeyword
            ? importTarget(node.arguments[0])
            : literal(node.arguments[0]),
          node,
        );
      ts.forEachChild(node, walk);
    };
    walk(source);
    for (const reference of source.referencedFiles)
      visit(resolve(dirname(file), reference.fileName), [...chain, name]);
    for (const reference of source.libReferenceDirectives)
      if (reference.fileName.startsWith("dom"))
        failures.push(`${name}: browser lib reference ${reference.fileName}`);
    for (const reference of source.typeReferenceDirectives)
      failures.push(
        `${name}: ambient type reference ${reference.fileName} requires explicit graph coverage`,
      );
  };
  for (const entry of entries) visit(resolve(root, entry), []);
  return {
    files: [...visited].map((file) => relative(root, file)),
    edges,
    failures: [...new Set(failures)],
  };
}
