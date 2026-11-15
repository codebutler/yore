// Run ▸ Run Tests prints into Output: one line per result, per problem and
// per line a test printed. Pure, so it is tested headless; PR 3's Tests panel
// replaces the result and problem lines.
import type { RunOutput } from "../../sdk/wren/runtime/runtime.ts";
import { testById, type ProjectDoc } from "../../sdk/wren/runtime/project-model.ts";
import { outputLine } from "../../sdk/wren/runtime/terminal-io.ts";
import type { TestProblem } from "../../sdk/wren/runtime/testing/runner.ts";
import type { TestResult } from "../../sdk/wren/runtime/testing/protocol.ts";

/** A test file's name, by id (the id when it is gone). */
export function testName(project: ProjectDoc, id: string): string {
  return testById(project, id)?.name ?? id;
}

/** A form's, UserControl's or module's name, by id. */
export function unitName(project: ProjectDoc, id: string): string {
  const form = [...project.forms, ...project.userControls].find((f) => f.id === id);
  return form?.doc.form.name ?? project.modules.find((m) => m.id === id)?.name ?? id;
}

/** One Output line per result: ✓ / – / ✗, the test's path (the file's name
 *  for a file-level result), its time, and a failure's message indented under
 *  it (click → the failing line). */
export function testResultLine(project: ProjectDoc, r: TestResult): RunOutput {
  const mark =
    r.status === "pass" ? "✓" : r.status === "skip" ? "–" : r.status === "new-snapshot" ? "+" : "✗";
  const where = r.path.length ? r.path.join(" › ") : testName(project, r.file);
  const message = r.failure ? `\n    ${r.failure.message.replace(/\n/g, "\n    ")}` : "";
  // A new snapshot passed; say which pictures it stored.
  const stored = (r.snapshots ?? []).filter((x) => x.status === "new").map((x) => x.name);
  const fresh = stored.length
    ? ` — new ${stored.length === 1 ? "snapshot" : "snapshots"} ${stored.map((n) => JSON.stringify(n)).join(", ")}`
    : "";
  return {
    kind: r.status === "fail" ? "error" : "info",
    text: `${mark} ${where} (${String(Math.round(r.ms))} ms)${fresh}${message}`,
    ...(r.failure?.line ? { unit: r.file, line: r.failure.line } : {}),
  };
}

/** A compile error, an unresolved library, a reporter that aborted: always a
 *  line in Output, clickable when it has a place (the test file, else the
 *  project's form or module). */
export function testProblemLine(project: ProjectDoc, p: TestProblem): RunOutput {
  const unit = p.file ?? p.unit;
  const where = p.file ? testName(project, p.file) : p.unit ? unitName(project, p.unit) : "project";
  return {
    kind: "error",
    text: `Problem (${where}${p.line ? `, line ${String(p.line)}` : ""}): ${p.message}`,
    ...(unit && p.line ? { unit, line: p.line } : {}),
  };
}

/** A test's `System.print` write as an Output line, or null for the bare
 *  newline Wren writes after each print (the same rule as a Start run). */
export function testStdoutLine(text: string): RunOutput | null {
  const line = outputLine(text);
  return line === null ? null : { kind: "stdout", text: line };
}
