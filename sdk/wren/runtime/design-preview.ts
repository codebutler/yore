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

import { Color } from "../../std/color.ts";
import { dbg } from "./design-preview-debug.ts";
import type { PropValue } from "./controls/types.ts";
import type { ProjectDoc } from "./project-model.ts";
import { programErrorText } from "./prelude.ts";
import { startProgramHost, type ProgramHost } from "./testing/program-host.ts";
import type { Fakes } from "./testing/fakes.ts";

/** The longest a preview boot may compute without yielding. The watchdog
 *  times the VM's computing, not its start-up (the worker spawn and the
 *  stdlib load, worker-client.ts), so a slow cold start does not count. */
export const PREVIEW_BUDGET_MS = 500;

export interface BoundPreview {
  /** Per control id, the bound rows (by property key) a preview read. A
   *  value that is not a string, number or boolean (colours as their text)
   *  is left out. */
  readonly values: ReadonlyMap<string, Readonly<Record<string, PropValue>>>;
  /** Why the boot failed (a compile error, a runtime error, the watchdog),
   *  one line of text. The values are empty or partial then. */
  readonly error?: string;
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
  /** The desktop services the boot sees (default: fresh fakes). A seam for
   *  tests that look at what the module did to them. */
  readonly fakes?: Fakes;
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
      const first = (
        JSON.parse(records[1]!) as { module?: string; line?: number; message?: string }[]
      )[0];
      if (first?.message) {
        const at =
          first.module && first.line && first.line > 0 ? ` (${first.module}:${first.line})` : "";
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
  const started = performance.now();
  dbg("request", formName, `budget ${budgetMs}ms`);
  let ended = false;
  /** The first bound row whose formula failed (its label, `status.Text`). */
  let failedBinding: string | null = null;
  let host: ProgramHost | null = null;
  try {
    host = await startProgramHost(project, {
      ...(opts.fakes ? { fakes: opts.fakes } : {}),
      ...(opts.file !== undefined ? { file: opts.file } : {}),
      ...(opts.libraries ? { libraries: opts.libraries } : {}),
      ...(signal ? { signal } : {}),
      thread: "worker",
      watchdog: {
        budgetMs,
        onNotResponding: (control) => {
          ended = true;
          control.end();
        },
      },
      startup: { form: formName },
      onBindingFailed: (_form, label) => void (failedBinding ??= label),
      stopBeforeLoad: true,
      refuseUnfaked: true,
    });
    const doc = project.forms.find((f) => f.doc.form.name === formName)?.doc;
    const values = new Map<string, Record<string, PropValue>>();
    for (const control of doc?.controls ?? []) {
      if (!control.binds) continue;
      for (const key of Object.keys(control.binds)) {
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
    dbg("values", `${Math.round(performance.now() - started)}ms`, Object.fromEntries(values));
    return { values };
  } catch (e) {
    if (signal?.aborted) throw abort();
    const error = ended
      ? `the preview timed out: the project computed for over ${budgetMs} ms (watchdog)`
      : failedBinding
        ? `${failedBinding}: ${errorLine(e)}`
        : errorLine(e);
    dbg("error", `${Math.round(performance.now() - started)}ms`, error);
    return { values: new Map(), error };
  } finally {
    if (host) await host.dispose();
  }
}
