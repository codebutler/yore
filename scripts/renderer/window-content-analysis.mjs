import ts from "typescript-api";

/** Derive fluent style methods from the toolkit's layout/paint mutation calls. */
export function contentStyleMethods(program) {
  const graph = new Map();
  for (const source of program.getSourceFiles()) {
    if (!source.fileName.endsWith("/sdk/gui/widgets/widget.ts")) continue;
    function visit(node) {
      if (ts.isMethodDeclaration(node) && node.name && ts.isIdentifier(node.name)) {
        const edges = new Set();
        function calls(child) {
          if (
            ts.isCallExpression(child) &&
            ts.isPropertyAccessExpression(child.expression) &&
            child.expression.expression.kind === ts.SyntaxKind.ThisKeyword
          )
            edges.add(child.expression.name.text);
          ts.forEachChild(child, calls);
        }
        if (node.body) calls(node.body);
        graph.set(node.name.text, edges);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  const styles = new Set(["layout", "paint"]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, dependencies] of graph) {
      if (!styles.has(name) && [...dependencies].some((value) => styles.has(value))) {
        styles.add(name);
        changed = true;
      }
    }
  }
  return styles;
}

export function windowContentCalls(program, include) {
  const checker = program.getTypeChecker(),
    styles = contentStyleMethods(program);
  function isWindow(type, seen = new Set()) {
    if (seen.has(type)) return false;
    seen.add(type);
    if (type.isUnionOrIntersection()) return type.types.some((part) => isWindow(part, seen));
    if (
      type.symbol?.declarations?.some(
        (declaration) =>
          declaration.getSourceFile().fileName.endsWith("/sdk/gui/widgets/window.ts") &&
          declaration.name?.getText() === "Window",
      )
    )
      return true;
    return type.getBaseTypes?.()?.some((base) => isWindow(base, seen)) ?? false;
  }
  const calls = [];
  for (const source of program.getSourceFiles()) {
    if (!include(source.fileName)) continue;
    function visit(node) {
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const key = ts.isPropertyAccessExpression(node)
          ? node.name.text
          : node.argumentExpression && ts.isStringLiteralLike(node.argumentExpression)
            ? node.argumentExpression.text
            : null;
        if (key && isWindow(checker.getTypeAtLocation(node.expression))) {
          const symbol =
            checker.getTypeAtLocation(node.expression).getProperty(key) ??
            checker.getNonNullableType(checker.getTypeAtLocation(node.expression)).getProperty(key);
          const inherited = symbol?.declarations?.some((declaration) =>
            /\/sdk\/gui\/(widgets\/widget|widget-kernel)\.ts$/.test(
              declaration.getSourceFile().fileName,
            ),
          );
          if (inherited || styles.has(key))
            calls.push({
              file: source.fileName,
              line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
              method: key,
              styling: styles.has(key),
              expression: node.getText().slice(0, 120),
            });
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return calls;
}
