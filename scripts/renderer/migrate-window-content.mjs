// Move reviewed content-style calls in Window variable initializers to the body.
// Preserve the Window variable and the order of all method calls/arguments.
import ts from "typescript-api";
import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";
const root = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, "");
const config = ts.readConfigFile(root + "/tsconfig.json", ts.sys.readFile);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
const program = ts.createProgram(parsed.fileNames, parsed.options);
const checker = program.getTypeChecker();
const styles = new Set(
  "fill bg flexCol color minH gap padX minW w padY boxBorder size padB padT p relative clip maxW feltSurface technicalFont".split(
    " ",
  ),
);
const changed = [];
for (const source of program.getSourceFiles()) {
  if (!source.fileName.startsWith(root + "/js/") || source.fileName.endsWith(".test.ts")) continue;
  const edits = [];
  function visit(node) {
    if (ts.isVariableStatement(node) && node.declarationList.declarations.length === 1) {
      const declaration = node.declarationList.declarations[0];
      let base = declaration.initializer;
      const calls = [];
      while (base && ts.isCallExpression(base) && ts.isPropertyAccessExpression(base.expression)) {
        calls.unshift({
          name: base.expression.name.text,
          suffix: source.text.slice(base.expression.expression.end, base.end),
        });
        base = base.expression.expression;
      }
      if (
        base &&
        ts.isIdentifier(declaration.name) &&
        (ts.isIdentifier(base) || ts.isPropertyAccessExpression(base)) &&
        checker.getTypeAtLocation(base).symbol?.name === "Window" &&
        calls.some((call) => styles.has(call.name)) &&
        !calls.some((call) => call.name === "flexRow")
      ) {
        const name = declaration.name.text;
        const start = node.getStart(source);
        const prefix = source.text.slice(start, declaration.initializer.getStart(source));
        const statements = [prefix + base.getText(source) + ";"];
        let target = null,
          chain = "";
        for (const call of calls) {
          const next = styles.has(call.name) ? name + ".body" : name;
          if (target !== next) {
            if (chain) statements.push(chain + ";");
            target = next;
            chain = target;
          }
          chain += call.suffix;
        }
        if (chain) statements.push(chain + ";");
        edits.push({ start, end: node.end, text: statements.join("\n") });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (!edits.length) continue;
  // Nested replacement regions need manual review, never overlapping edits.
  edits.sort((a, b) => a.start - b.start);
  if (edits.some((edit, index) => index && edit.start < edits[index - 1].end))
    throw new Error("Nested window migration in " + source.fileName);
  let text = source.text;
  for (const edit of edits.reverse())
    text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  if (process.argv.includes("--write")) writeFileSync(source.fileName, text);
  changed.push({ file: source.fileName.slice(root.length + 1), declarations: edits.length });
}
console.log(JSON.stringify(changed, null, 2));
