// Scribe's pure layout/path helpers and per-window run state. Wren error
// presentation and diagnostic ownership live in js/wren/diagnostics.ts.
// Dictionary groups and completions live in js/scripting/dictionary-model.ts.

import type { createVM } from "../../wren/index.ts";
import { needsMore, buildInterpretSource } from "../../wren/repl.ts";
import type { ConsoleEntryKind } from "../../../sdk/gui/toolkit.ts";
import {
  createLiveDiagnostics,
  createWrenErrorPrinter,
  wrenErrorsToDiagnostics,
  type WrenErrorRecord,
} from "../../wren/diagnostics.ts";

export const SPLIT_MIN = 0.2;
export const SPLIT_MAX = 0.85;
export const SPLIT_DEFAULT = 0.6;
export const DICT_MIN_PX = 200;
export const DICT_DEFAULT_PX = 320;

export function clampSplit(r: number): number {
  return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, r));
}

export function pathLabel(path: string | null | undefined): string {
  if (!path) return "Scribe";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base || "Scribe";
}

// Per-window execution state. The lifecycle owns the VM lifetime; the view
// only dispatches actions and presents these values. Runtime import is lazy
// so path/diagnostic helpers remain importable headlessly.
//
// Scripts run in a worker-hosted VM (roadmap W1), so Stop can terminate an
// infinite loop. `vmEpoch` fences one VM's lifetime: Stop, Reset and window
// close bump it, and every callback or await that outlives its VM checks it
// before touching the view — late output, a late startup result, or the
// rejection of an interrupted interpret belong to a VM that no longer exists.
// The compile checks (createLiveDiagnostics) run in their own scratch
// workers and are unaffected by either lifecycle.
type WrenVM = Awaited<ReturnType<typeof createVM>>;
export interface ScribeRuntimeState {
  vm: WrenVM | null;
  vmBusy: boolean;
  vmEpoch: number;
  replBuffer: string;
  replCounter: number;
  runErrors: WrenErrorRecord[] | null;
  diagnostics: ReturnType<typeof createLiveDiagnostics>;
  errorPrinter: ReturnType<typeof createWrenErrorPrinter>;
  view: {
    getEditorValue(): string;
    appendOutput(text: string, kind: ConsoleEntryKind): void;
    setVmBusy(busy: boolean): void;
    setVmStatus(label: string, state: "running" | "error" | null): void;
    setPromptCont(value: boolean): void;
  };
}
/** Release a runtime error whose stack never arrived. */
function flushErrorPrinter(entry: ScribeRuntimeState): void {
  for (const text of entry.errorPrinter.flush()) entry.view.appendOutput(text, "error");
}

/** A worker can die without Stop. A non-null dead handle must not be reused. */
export function dropDeadVM<T extends { alive(): boolean }>(vm: T | null): T | null {
  return vm && vm.alive() ? vm : null;
}

async function ensureVM(entry: ScribeRuntimeState, epoch: number): Promise<WrenVM> {
  entry.vm = dropDeadVM(entry.vm);
  if (entry.vm) return entry.vm;
  entry.view.setVmStatus("VM starting…", "running");
  const { createVM } = await import("../../wren/index.ts");
  const vm = await createVM({
    thread: "worker",
    stdlib: true,
    write: (s: string) => {
      if (entry.vmEpoch !== epoch) return;
      const trimmed = s.replace(/\n$/, "");
      if (trimmed) entry.view.appendOutput(trimmed, "stdout");
    },
    onLibrarySettled: () => {
      if (entry.vmEpoch !== epoch) return;
      flushErrorPrinter(entry);
    },
    onError: (type: number, module: string, line: number, message: string) => {
      if (entry.vmEpoch !== epoch) return;
      // A runtime error's own record has no location (module "", line -1);
      // the printer holds it until the first user frame supplies one.
      for (const text of entry.errorPrinter.push({ type, module, line, message })) {
        entry.view.appendOutput(text, "error");
      }
      // Only an editor Run has a buffer open — see ScribeRuntimeState.runErrors.
      entry.runErrors?.push({ type, module, line, message });
    },
  });
  // Stop/close can happen during async startup. Dispose that late result
  // and never let it run source or replace a newer VM.
  if (entry.vmEpoch !== epoch) {
    vm.dispose();
    throw new Error("wren: VM disposed");
  }
  entry.vm = vm;
  entry.view.setVmStatus("Running…", "running");
  return vm;
}

export async function runEditor(entry: ScribeRuntimeState): Promise<void> {
  if (entry.vmBusy) return;
  const source = entry.view.getEditorValue();
  if (!source.trim()) return;
  const epoch = entry.vmEpoch;
  entry.vmBusy = true;
  entry.view.setVmBusy(true);
  entry.view.setVmStatus("Running…", "running");
  const diagnosticRun = entry.diagnostics.beginRun();
  const errors: WrenErrorRecord[] = [];
  entry.runErrors = errors;
  try {
    const vm = await ensureVM(entry, epoch);
    entry.view.appendOutput("// Run", "info");
    const result = await vm.interpret(source);
    if (entry.vmEpoch !== epoch) return;
    entry.view.setVmStatus(
      result === 0 ? "VM ready" : "Run finished with errors",
      result === 0 ? null : "error",
    );
  } catch (e) {
    if (entry.vmEpoch !== epoch) return;
    entry.vm?.dispose();
    entry.vm = null;
    entry.view.appendOutput(String((e as { message?: string } | undefined)?.message ?? e), "error");
    entry.view.setVmStatus("VM error", "error");
  } finally {
    // A stopped run owns nothing any more: releaseVM already reset the
    // printer, the run buffer and the busy state, and a stopped script has
    // no error to mark.
    if (entry.vmEpoch === epoch) {
      flushErrorPrinter(entry);
      entry.runErrors = null;
      entry.vmBusy = false;
      entry.view.setVmBusy(false);
      const diagnostics = wrenErrorsToDiagnostics(errors);
      entry.diagnostics.finishRun(diagnosticRun, diagnostics);
    }
  }
}

/** End this window's VM lifetime: terminate it and drop its user state. */
export function releaseVM(entry: ScribeRuntimeState): void {
  entry.vmEpoch++;
  entry.vm?.dispose();
  entry.vm = null;
  entry.vmBusy = false;
  entry.runErrors = null;
  entry.errorPrinter.flush();
  entry.replBuffer = "";
  entry.replCounter = 0;
  entry.view.setVmBusy(false);
  entry.view.setPromptCont(false);
}

export function stopVM(entry: ScribeRuntimeState): void {
  if (!entry.vmBusy) return;
  releaseVM(entry);
  entry.view.appendOutput("// Stopped; VM reset", "info");
  entry.view.setVmStatus("VM stopped", null);
}

export async function resetVM(entry: ScribeRuntimeState): Promise<void> {
  if (entry.vmBusy) return;
  releaseVM(entry);
  entry.view.appendOutput("// VM reset", "info");
  entry.view.setVmStatus("VM idle", null);
}

export async function submitReplLine(entry: ScribeRuntimeState, line: string): Promise<void> {
  if (entry.vmBusy) {
    entry.view.appendOutput(line, "input");
    entry.view.appendOutput("// VM busy, ignoring", "info");
    return;
  }

  // Multi-line buffer: append, then decide whether to dispatch or wait for
  // more. The prompt switches to `…` while the buffer is open.
  entry.replBuffer += (entry.replBuffer ? "\n" : "") + line;
  entry.view.appendOutput((entry.replBuffer === line ? "> " : "… ") + line, "input");

  if (needsMore(entry.replBuffer)) {
    entry.view.setPromptCont(true);
    return;
  }

  const source = entry.replBuffer;
  entry.replBuffer = "";
  entry.view.setPromptCont(false);

  const epoch = entry.vmEpoch;
  entry.vmBusy = true;
  entry.view.setVmBusy(true);
  entry.view.setVmStatus("Running…", "running");
  try {
    const vm = await ensureVM(entry, epoch);
    const toRun = buildInterpretSource(source, entry.replCounter++);
    const result = await vm.interpret(toRun);
    if (entry.vmEpoch !== epoch) return;
    entry.view.setVmStatus(
      result === 0 ? "VM ready" : "Last statement failed",
      result === 0 ? null : "error",
    );
  } catch (e) {
    if (entry.vmEpoch !== epoch) return;
    entry.vm?.dispose();
    entry.vm = null;
    entry.view.appendOutput(String((e as { message?: string } | undefined)?.message ?? e), "error");
    entry.view.setVmStatus("VM error", "error");
  } finally {
    if (entry.vmEpoch === epoch) {
      flushErrorPrinter(entry);
      entry.vmBusy = false;
      entry.view.setVmBusy(false);
    }
  }
}
