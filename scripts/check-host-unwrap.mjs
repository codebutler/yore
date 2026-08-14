#!/usr/bin/env bun
// Capability gate for #627: Host.node() exposes the DOM-backed El hidden by a
// Host handle, so only files declared as DOM drivers may call it.  Unlike a
// text search, the checker asks TypeScript for the receiver type; this avoids
// confusing El.node(), WindowHandle.node(), or an unrelated object's node()
// with the Host escape hatch.

import * as ts from "typescript";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = process.cwd();
const configPath = join(root, "tsconfig.json");
const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
if (configFile.error) {
  throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n"));
}
const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, dirname(configPath));
const program = ts.createProgram(parsed.fileNames, parsed.options);
const checker = program.getTypeChecker();

const driverConfig = JSON.parse(readFileSync(join(root, "tsconfig.drivers.json"), "utf8"));
const drivers = new Set(
  driverConfig.files
    .filter((file) => file.startsWith("js/apps/") && !file.endsWith(".d.ts"))
    .map((file) => resolve(root, file)),
);

function includesHost(type) {
  if (type.isUnionOrIntersection()) return type.types.some(includesHost);
  const symbol = type.aliasSymbol ?? type.getSymbol();
  if (symbol?.getName() !== "Host") return false;
  return (symbol.declarations ?? []).some(
    (declaration) =>
      resolve(declaration.getSourceFile().fileName) === join(root, "sdk/platform/dom.ts"),
  );
}

const findings = [];
for (const source of program.getSourceFiles()) {
  const file = resolve(source.fileName);
  if (!file.startsWith(join(root, "js") + "/") || file.endsWith(".d.ts")) continue;

  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "node" &&
      includesHost(checker.getTypeAtLocation(node.expression.expression)) &&
      !drivers.has(file)
    ) {
      const { line } = source.getLineAndCharacterOfPosition(node.expression.name.getStart());
      findings.push(`${relative(root, file)}:${line + 1}`);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

if (findings.length) {
  console.error(
    "✗ host-unwrap gate: Host.node() is a driver-only DOM escape hatch; add a real driver to tsconfig.drivers.json or replace the unwrap with a widget/platform capability (#627).",
  );
  for (const finding of findings) console.error(`  ${finding}`);
  process.exit(1);
}

console.log(`✓ host-unwrap gate: Host.node() is confined to ${drivers.size} declared app drivers.`);
