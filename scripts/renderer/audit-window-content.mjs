// Inventory Window member access; --check rejects content styling on frame roots.
// Erased any/Widget types and dynamically computed member names require review.
import ts from "typescript-api";
import { fileURLToPath } from "node:url";
import { windowContentCalls } from "./window-content-analysis.mjs";
const root = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, "");
const config = ts.readConfigFile(root + "/tsconfig.json", ts.sys.readFile);
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
if (parsed.errors.length)
  throw new Error(
    ts.formatDiagnosticsWithColorAndContext(parsed.errors, {
      getCurrentDirectory: () => root,
      getCanonicalFileName: (value) => value,
      getNewLine: () => "\n",
    }),
  );
const program = ts.createProgram(parsed.fileNames, parsed.options);
const calls = windowContentCalls(
  program,
  (file) => file.startsWith(root + "/js/") && !file.endsWith(".test.ts"),
).map((call) => ({ ...call, file: call.file.slice(root.length + 1) }));
if (process.argv.includes("--check")) {
  const failures = calls.filter((call) => call.styling);
  if (failures.length) {
    console.error(JSON.stringify(failures, null, 2));
    process.exitCode = 1;
  } else console.log("✓ Window content styles target semantic bodies.");
} else console.log(JSON.stringify(calls, null, 2));
