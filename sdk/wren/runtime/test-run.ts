// Test-only: boot a Wrench project on the real Wren VM (testing/program-host.ts)
// with its controls built as runtime.ts builds them and answered by the same
// generated dispatch and the same control host (control-host.ts) — the same
// prelude, boot, start and event sources, the same routing (the form's
// method, then a closure), the same form lifecycle (load / show / hide /
// unload) and dialog message loop. The windows are flags; what stands in
// for them here is only what a window owns: which forms are loaded and
// shown, a form's own properties, focus and stacking (nothing to model).
// What a test asserts is the Wren the user would run. Not imported by app
// code.

import type { ProjectDoc } from "./project-model.ts";
import {
  startProgramHost,
  type TestRun,
  type TestRunOptions,
  type PrintedDocument,
} from "./testing/program-host.ts";

export type { TestRun, TestRunOptions, PrintedDocument };

/** Compile the project, boot every form, run the startup object: the
 *  headless program host (testing/program-host.ts) on a main-thread VM, or
 *  a worker one when the run steps into the start. A run is never disposed
 *  here, so each one's window presenter stays in the page's chain (it
 *  forwards other programs' windows) for the rest of the test file. */
export async function startTestRun(p: ProjectDoc, opts: TestRunOptions = {}): Promise<TestRun> {
  return startProgramHost(p, { ...opts, thread: opts.stepInto ? "worker" : "main" });
}
