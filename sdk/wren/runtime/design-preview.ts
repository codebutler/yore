import { defined as checkedInvariant } from "../invariants.ts";
import { itemAt } from "../../std/array.ts";
// A design-time look at a form's bound rows: the project's modules and the
// form are booted once, headless, exactly as a Run boots them up to the
// form's Load (every module's top-level code, the form's tray_() and
// bindings_()), and each bound row's value is read as its widget reports it.
// The designer paints those values in place of the formulas.
//
// The boot is a sandbox. It runs on a worker VM under a watchdog, over the
// desktop-service fakes (testing/fakes.ts), so a module's top level can read
// and write "files", reach for "the network" or ask for a dialog without
// touching anything real. It fails closed: a `system/` or `net/` service
// no fake replaces (Appearance, Prefs, Screensaver, Packages, YoreNet, ...)
// answers every member with "<Class>.<member> is not available in a design
// preview" (`refuseUnfaked`, sdk/wren/stdlib.ts has the rule), so a preview
// can never change the real desktop or raise a permission prompt. It is
// one-shot: the VM is disposed before this returns, so no timer or component
// outlives the preview. Load and Show never run, and no handler is called
// by the preview itself; one a bound formula or a module's top level queued
// during the boot (a block, a signal's effect) still runs when the boot
// settles, because the host drains the queue before it returns.
//
// Debug: localStorage["yore.wrench.previewDebug"]="1" logs `[wrench-preview]`
// lines (boot ms, the values read, the error).

import { formatLocale } from "../../platform/format-locale.ts";
import { Color } from "../../std/color.ts";
import { hourChoice } from "../../system/time-format.ts";
import { dbg } from "./design-preview-debug.ts";
import { BUILTIN_CONTROLS } from "./controls/registry.ts";
import type { PropValue } from "./controls/types.ts";
import type { ProjectDoc } from "./project-model.ts";
import { formBindings, programErrorText } from "./prelude.ts";
import { startProgramHost, type ProgramHost } from "./testing/program-host.ts";
import { ProgramStopped } from "./testing/program-failure.ts";
import type { Fakes } from "./testing/fakes.ts";

/** The longest a preview boot may compute without yielding. The watchdog
 *  times the VM's computing, not its start-up (the worker spawn and the
 *  stdlib load, worker-client.ts), so a slow cold start does not count. */
export const PREVIEW_BUDGET_MS = 500;

/** The longest a whole preview boot may take, however it spends the time. */
export const PREVIEW_DEADLINE_MS = 3000;

export interface BoundPreview {
  /** Per control id, the bound rows (by property key) a preview read. A
   *  value that is not a string, number or boolean (colours as their text)
   *  is left out. */
  readonly values: ReadonlyMap<string, Readonly<Record<string, PropValue>>>;
  /** Why the boot failed (a compile error, a runtime error, the watchdog),
   *  one line of text. The values are empty or partial then. */
  readonly error?: string;
  /** Per control id, the bound rows (by key) whose formula failed, each with
   *  its error as one line naming the binding (`status.Text: kaboom`). A failed row is isolated: it has no value here, and every
   *  other row still reads. Absent: none failed. */
  readonly failed?: ReadonlyMap<string, Readonly<Record<string, string>>>;
}

export interface BoundPreviewOptions {
  /** The project file's path, for resolving its libraries. */
  readonly file?: string;
  /** The library files the project imports, by path. */
  readonly libraries?: ReadonlyMap<string, string>;
  /** Aborting rejects the preview (and disposes the VM at once). */
  readonly signal?: AbortSignal;
  /** The watchdog's budget (default `PREVIEW_BUDGET_MS`). */
  readonly budgetMs?: number;
  /** The wall-clock limit for the boot, from the moment its VM is up
   *  (default `PREVIEW_DEADLINE_MS`): past it the boot is abandoned, its VM disposed, and `error` says so. The
   *  watchdog counts computing only, so a host call that never settles would
   *  otherwise hold a worker for good. */
  readonly deadlineMs?: number;
  /** The desktop services the boot sees (default: fresh fakes). A seam for
   *  tests that look at what the module did to them. */
  readonly fakes?: Fakes;
}

/** The row kinds whose value is a scalar the designer paints as it is. A
 *  list row (a Repeater's or a Select's Items) reads as a scalar but
 *  is not one; a preview carrying it would paint "" over the real rows. */
const SCALAR_ROWS: ReadonlySet<string> = new Set([
  "text",
  "multiline",
  "number",
  "boolean",
  "color",
  "enum",
]);

/** Whether a control's row `key` is a scalar kind. A control type the
 *  registry lacks (a UserControl) has no rows to check: its scalars carry. */
function scalarRow(type: string, key: string): boolean {
  let rows: readonly { readonly key: string; readonly kind: string }[];
  try {
    rows = BUILTIN_CONTROLS.type(type).props;
  } catch {
    return true;
  }
  const row = rows.find((r) => r.key === key);
  return row === undefined || SCALAR_ROWS.has(row.kind);
}

/** A value as a PropValue, or null for one a preview does not carry. */
function marshal(value: unknown): PropValue | undefined {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return value;
  // A Color (a colour row's value) as its text; nothing else is carried.
  if (value instanceof Color) return value.toString();
  return undefined;
}

/** A failure as one line: the program host reports a VM's error records as
 *  JSON after its own prefix; the first record is the error itself (the rest
 *  are the stack). Anything else is its message as it is. */
function errorLine(e: unknown): string {
  const text = (e instanceof Error ? e.message : String(e)).trim();
  const records = /(\[\{.*\}\])\s*$/s.exec(text);
  if (records) {
    try {
      const first = itemAt(
        JSON.parse(checkedInvariant(records[1], "required records[1]")) as {
          module?: string;
          line?: number;
          message?: string;
        }[],
        0,
      );
      if (first?.message) {
        const at =
          first.module && first.line && first.line > 0
            ? ` (${first.module}:${String(first.line)})`
            : "";
        return programErrorText(first.message) + at;
      }
    } catch {
      // Not the host's record list: the message stands.
    }
  }
  return text || "the preview failed";
}

/**
 * Boot `project`'s form `formName` up to its bound rows and read them.
 * Never throws for the program's faults (they come back as `error`); rejects
 * only when `opts.signal` aborts.
 */
export async function previewBoundValues(
  project: ProjectDoc,
  formName: string,
  opts: BoundPreviewOptions = {},
): Promise<BoundPreview> {
  const signal = opts.signal;
  const abort = () => new Error("the preview was cancelled");
  if (signal?.aborted) throw abort();
  const budgetMs = opts.budgetMs ?? PREVIEW_BUDGET_MS;
  const deadlineMs = opts.deadlineMs ?? PREVIEW_DEADLINE_MS;
  // The boot ends on the caller's signal or on the deadline, whichever is first.
  const boot = new AbortController();
  let timedOut = false;
  const hasTimedOut = (): boolean => timedOut;
  const onCallerAbort = () => {
    boot.abort();
  };
  signal?.addEventListener("abort", onCallerAbort, { once: true });
  // The clock starts once the VM is up: a worker's cold start and the stdlib
  // load are the machine's, not the project's, and a slow first boot must not
  // read as a timeout. Everything after (compiling, top-level code, parked
  // host calls) is inside it.
  let timer: ReturnType<typeof setTimeout> | null = null;
  const currentTimer = (): ReturnType<typeof setTimeout> | null => timer;
  const startDeadline = () => {
    if (currentTimer() !== null) return;
    timer = setTimeout(() => {
      timedOut = true;
      boot.abort();
    }, deadlineMs);
  };
  const started = performance.now();
  dbg("request", formName, `budget ${String(budgetMs)}ms`);
  let ended = false;
  const hasEnded = (): boolean => ended;
  /** The first bound row whose formula failed (its label, `status.Text`). */
  let failedBinding: string | null = null;
  const bindingFailure = (): string | null => failedBinding;
  /** The isolated bound rows whose formula failed, by label, with the error. */
  const failedRows = new Map<string, string>();
  let host: ProgramHost | null = null;
  try {
    host = await startProgramHost(project, {
      ...(opts.fakes ? { fakes: opts.fakes } : {}),
      // The canvas shows times as the program will write them here.
      timeReader: { hours: hourChoice, locale: formatLocale },
      ...(opts.file !== undefined ? { file: opts.file } : {}),
      ...(opts.libraries ? { libraries: opts.libraries } : {}),
      signal: boot.signal,
      thread: "worker",
      watchdog: {
        budgetMs,
        onNotResponding: (control) => {
          ended = true;
          control.end();
        },
      },
      startup: { form: formName },
      onVmReady: startDeadline,
      onBindingFailed: (_form, label, message) => {
        // An isolated row (the preview's) gives its error and the boot goes
        // on; a row that aborted the boot names it in the error.
        if (message !== undefined) failedRows.set(label, `${label}: ${programErrorText(message)}`);
        else failedBinding ??= label;
      },
      stopBeforeLoad: true,
      refuseUnfaked: "all",
    });
    const doc = project.forms.find((f) => f.doc.form.name === formName)?.doc;
    const values = new Map<string, Record<string, PropValue>>();
    const failed = new Map<string, Record<string, string>>();
    for (const binding of formBindings(doc?.controls ?? [])) {
      const message = failedRows.get(binding.label);
      if (message === undefined) continue;
      const row = failed.get(binding.id) ?? {};
      row[binding.key] = message;
      failed.set(binding.id, row);
    }
    for (const control of doc?.controls ?? []) {
      if (!control.binds) continue;
      for (const key of Object.keys(control.binds)) {
        if (!scalarRow(control.type, key) || failed.get(control.id)?.[key] !== undefined) continue;
        let read: unknown;
        try {
          read = host.get(control.id, key);
        } catch {
          continue;
        }
        const value = marshal(read);
        if (value === undefined) continue;
        const row = values.get(control.id) ?? {};
        row[key] = value;
        values.set(control.id, row);
      }
    }
    dbg(
      "values",
      `${String(Math.round(performance.now() - started))}ms`,
      Object.fromEntries(values),
    );
    if (failed.size) dbg("failed rows", Object.fromEntries(failed));
    return { values, ...(failed.size ? { failed } : {}) };
  } catch (e) {
    if (signal?.aborted) throw abort();
    const binding = bindingFailure();
    // The deadline explains the failure only when it stopped the boot: a
    // boot that already failed (a compile error) says why, even when the
    // deadline runs out while its VM is torn down.
    const error =
      hasTimedOut() && e instanceof ProgramStopped
        ? `the preview took longer than ${String(deadlineMs / 1000)} s and was stopped`
        : hasEnded()
          ? `the preview timed out: the project computed for over ${String(budgetMs)} ms (watchdog)`
          : binding
            ? `${binding}: ${errorLine(e)}`
            : errorLine(e);
    dbg("error", `${String(Math.round(performance.now() - started))}ms`, error);
    return { values: new Map(), error };
  } finally {
    const pendingTimer = currentTimer();
    if (pendingTimer !== null) clearTimeout(pendingTimer);
    signal?.removeEventListener("abort", onCallerAbort);
    if (host) await host.dispose();
  }
}
