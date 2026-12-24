// The designer's live preview, as policy: when to ask the headless preview
// (sdk/wren/runtime/design-preview.ts) for a form's bound values, which
// answer to believe, and what to say when it fails. The preview itself is a
// one-shot boot of the project; this wraps it so a stream of edits costs a
// stream of cheap requests and at most one boot in flight.
//
//   - Debounced: `request()` boots 300 ms after the last request, so typing
//     in a Code tab or dragging a control boots once, when it settles.
//   - Superseding: a newer boot aborts the older one, and a result that
//     arrives for anything but the newest is dropped, so a slow old project
//     never paints over a newer one.
//   - Last good: a failed preview (compile error, runtime error, watchdog)
//     keeps the values of the last good one. A bound row whose own formula
//     failed (the boot isolates each binding) keeps its last good value
//     too, and is reported as failed so the designer can mark it stale;
//     the other rows take their new values.
//   - Quiet: an error is reported once per distinct message, not once per
//     keystroke; it can be reported again after a preview has succeeded.
//
// Pure policy over an injected `preview` and timers, so it is bun-tested
// without a worker (live-preview.test.ts). Debug: the same
// `localStorage["yore.wrench.previewDebug"]="1"` as the preview, `[wrench-preview]`.

import type { PropertyBinding } from "../../sdk/gui/toolkit.ts";
import type { BoundPreview, BoundPreviewOptions } from "../../sdk/wren/runtime/design-preview.ts";
import { dbg } from "../../sdk/wren/runtime/design-preview-debug.ts";
import { parseLibrary } from "../../sdk/wren/runtime/libraries.ts";
import type { ProjectDoc } from "../../sdk/wren/runtime/project-model.ts";
import { propertyAt } from "../../sdk/std/record.ts";

/** How long the project must sit still before it is previewed. */
export const PREVIEW_DEBOUNCE_MS = 300;

/** Why something that starts by itself did not, on its line in Output. */
export const NOT_AGREED =
  "This project, or a library it imports, may not have been written on this computer, or a script or a partner changed it. Start it or run its tests, and Wrench asks whether it may run.";

/** What a preview may boot, or that nobody said it may run ("later": not known
 *  yet, as the window opens). */
export type PreviewAnswer =
  | { readonly project: ProjectDoc; readonly libraries?: ReadonlyMap<string, string> }
  | "no"
  | "later";

/** Whether all of `code` is in what may run. */
export function hasCode(may: Exclude<PreviewAnswer, string>, code: readonly string[]): boolean {
  const had = new Set([
    ...may.project.modules.map((module) => module.code),
    ...may.project.userControls.map((control) => control.doc.code),
  ]);
  for (const [path, text] of may.libraries ?? []) {
    const library = parseLibrary(path, text);
    if (!("error" in library)) for (const control of library.controls) had.add(control.doc.code);
  }
  return code.every((part) => had.has(part));
}

type PreviewValues = BoundPreview["values"];
/** Per control id, the bound rows whose formula failed, with the error. */
export type PreviewFailures = NonNullable<BoundPreview["failed"]>;
const NO_FAILURES: PreviewFailures = new Map();

export interface LivePreviewOptions {
  /** The project as it is now (read when the boot starts). */
  project: () => ProjectDoc;
  /** The form to preview, or null for none (a request then does nothing). */
  form: () => string | null;
  /** What else the boot needs: the project file and its libraries. */
  options?: () => Pick<BoundPreviewOptions, "file" | "libraries">;
  /** A new set of values has landed, with the rows whose formula failed
   *  (they hold their last good value, when there was one). */
  onValues: (values: PreviewValues, failed: PreviewFailures) => void;
  /** A preview failed with a message not just reported. */
  onError: (message: string) => void;
  /** The preview (default: the real one, loaded on first use). */
  preview?: (
    project: ProjectDoc,
    form: string,
    opts?: BoundPreviewOptions,
  ) => Promise<BoundPreview>;
  /** The debounce timer (default: setTimeout). */
  timers?: {
    set: (fn: () => void, ms: number) => unknown;
    clear: (handle: unknown) => void;
  };
  debounceMs?: number;
}

export interface LivePreview {
  /** The project or its code changed: preview it once it settles. */
  request(): void;
  /** Stop: drop the pending request and abort the boot in flight. The last
   *  good values stay. Used while the preview is not wanted (a Run is live,
   *  no Design tab is in front); `request()` starts it again. */
  cancel(): void;
  /** True from a `request()` until a preview for it has landed (as values or
   *  as an error). A `cancel()` leaves it set, so a caller that stopped asking
   *  can tell on return whether it still owes an answer. */
  stale(): boolean;
  /** The last good values (empty before the first preview). */
  values(): PreviewValues;
  /** Stop for good: nothing more is booted or reported. */
  dispose(): void;
}

/** The real preview, loaded when first wanted: the program host behind it
 *  is no part of opening Wrench. */
export async function bootPreview(
  project: ProjectDoc,
  form: string,
  opts?: BoundPreviewOptions,
): Promise<BoundPreview> {
  const { previewBoundValues } = await import("../../sdk/wren/runtime/design-preview.ts");
  return previewBoundValues(project, form, opts);
}

export function createLivePreview(opts: LivePreviewOptions): LivePreview {
  const run = opts.preview ?? bootPreview;
  const timers = opts.timers ?? {
    set: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clear: (handle: unknown) => {
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    },
  };
  const debounceMs = opts.debounceMs ?? PREVIEW_DEBOUNCE_MS;
  let good: PreviewValues = new Map();
  let timer: unknown = null;
  let controller: AbortController | null = null;
  /** Which boot is the newest; a result for any other is dropped. */
  let generation = 0;
  let reported: string | null = null;
  let disposed = false;
  let dirty = false;

  function stopTimer(): void {
    if (timer !== null) timers.clear(timer);
    timer = null;
  }

  /** End the boot in flight; its result is dropped whatever it is. */
  function abortFlight(): void {
    generation++;
    controller?.abort();
    controller = null;
  }

  function boot(): void {
    timer = null;
    if (disposed) return;
    const form = opts.form();
    if (form === null) return;
    abortFlight();
    const mine = generation;
    const mineController = (controller = new AbortController());
    const started = Date.now();
    run(opts.project(), form, { ...opts.options?.(), signal: mineController.signal }).then(
      (result) => {
        if (disposed || mine !== generation) {
          dbg("superseded", form);
          return;
        }
        controller = null;
        // Only the answer to the latest request settles it: a newer one still
        // in its debounce window is owed.
        if (timer === null) dirty = false;
        if (result.error !== undefined) {
          dbg("kept last good values:", result.error);
          if (result.error !== reported) {
            reported = result.error;
            opts.onError(result.error);
          }
          return;
        }
        const failed = result.failed ?? NO_FAILURES;
        good = keepLastGood(result.values, failed, good);
        dbg(
          "landed",
          `${String(Date.now() - started)}ms`,
          failed.size ? `${String(failed.size)} failed` : "",
        );
        // A failed row is told once, like a failed boot.
        const message = failureText(failed);
        if (message !== reported) {
          reported = message;
          if (message !== null) opts.onError(message);
        }
        opts.onValues(good, failed);
      },
      (error: unknown) => {
        // An aborted boot (superseded, cancelled, disposed) is no failure.
        if (disposed || mine !== generation || mineController.signal.aborted) return;
        controller = null;
        // Only the answer to the latest request settles it: a newer one still
        // in its debounce window is owed.
        if (timer === null) dirty = false;
        const message = error instanceof Error ? error.message : String(error);
        dbg("failed:", message);
        if (message !== reported) {
          reported = message;
          opts.onError(message);
        }
      },
    );
  }

  return {
    request() {
      if (disposed) return;
      dbg("request");
      dirty = true;
      stopTimer();
      timer = timers.set(boot, debounceMs);
    },
    cancel() {
      stopTimer();
      abortFlight();
    },
    stale: () => dirty,
    values: () => good,
    dispose() {
      disposed = true;
      stopTimer();
      abortFlight();
    },
  };
}

/** `values`, with each failed row's value from `last` where it had one. */
export function keepLastGood(
  values: PreviewValues,
  failed: PreviewFailures,
  last: PreviewValues,
): PreviewValues {
  if (!failed.size) return values;
  const out = new Map(values);
  for (const [id, rows] of failed)
    for (const key of Object.keys(rows)) {
      const kept = last.get(id)?.[key];
      if (kept !== undefined) out.set(id, { ...out.get(id), [key]: kept });
    }
  return out;
}

/** The selection's bound rows, each marked stale with the reason when the
 *  last preview could not read it (Properties dims the row and names the
 *  error in its tooltip). One control selected only: a mixed selection
 *  shows no bindings. */
export function staleBindings(
  bound: readonly PropertyBinding[],
  selected: readonly { readonly id: string }[],
  failed: PreviewFailures | undefined,
): readonly PropertyBinding[] {
  const only = selected.length === 1 ? selected[0] : undefined;
  const rows = only === undefined ? undefined : failed?.get(only.id);
  if (!rows) return bound;
  return bound.map((b) =>
    propertyAt(rows, b.key) === undefined ? b : { ...b, stale: rows[b.key] },
  );
}

/** The failed rows as one line (`status.Text: kaboom; …`), or null for none. */
function failureText(failed: PreviewFailures): string | null {
  const lines = [...failed.values()].flatMap((rows) => Object.values(rows));
  return lines.length ? lines.join("; ") : null;
}

/** Whether two previews read the same values (structurally: a boot returns
 *  new maps every time, so identity says nothing). */
export function samePreview(a: PreviewValues, b: PreviewValues): boolean {
  if (a.size !== b.size) return false;
  for (const [id, rowsA] of a) {
    const rowsB = b.get(id);
    if (!rowsB) return false;
    const keys = Object.keys(rowsA);
    if (keys.length !== Object.keys(rowsB).length) return false;
    for (const key of keys) if (rowsA[key] !== rowsB[key]) return false;
  }
  return true;
}

/** The fields of a control (and of a form's own spec, and of either's
 *  mobile overrides) that only place or size it. */
const GEOMETRY_FIELDS: ReadonlySet<string> = new Set(["x", "y", "width", "height"]);

/** A member that reads a widget's place or size, in Wren code or a formula
 *  (`panel.width`, `e.height`, `button.getLeft()`, `box.measure()`). */
const READS_GEOMETRY =
  /\.\s*(?:x|y|width|height|left|top|getWidth|getHeight|getLeft|getTop|measure\w*|bounds|rect)\b/;

type Fields = Readonly<Record<string, unknown>>;

/** Whether `a` and `b` differ in a field other than the geometry ones
 *  (compared one level deep: the mobile overrides are their own record). */
function differsBeyondGeometry(a: Fields, b: Fields): boolean {
  if (a === b) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (GEOMETRY_FIELDS.has(key) || a[key] === b[key]) continue;
    if (key === "mobile" && a[key] && b[key]) {
      if (differsBeyondGeometry(a[key] as Fields, b[key] as Fields)) return true;
      continue;
    }
    return true;
  }
  return false;
}

/** Every string the preview's boot could read: code, formulas, props. */
function* projectText(value: unknown): Generator<string> {
  if (typeof value === "string") yield value;
  else if (Array.isArray(value)) for (const item of value) yield* projectText(item);
  else if (value && typeof value === "object")
    for (const item of Object.values(value)) yield* projectText(item);
}

/**
 * Whether going from `before` to `after` can change what the preview reads.
 * A change that only moves or resizes controls (or the form) cannot, unless
 * some code or formula reads a geometry member — then any change can. Every
 * other change, and no `before`, does. Conservative: a false "needed" costs
 * one boot (~0.5 s); a false "not needed" would show stale values.
 */
export function previewNeeded(before: ProjectDoc | null, after: ProjectDoc): boolean {
  if (before === null) return true;
  if (before === after) return false;
  const { forms: formsA, ...restA } = before;
  const { forms: formsB, ...restB } = after;
  if (formsA.length !== formsB.length) return true;
  for (const key of new Set([...Object.keys(restA), ...Object.keys(restB)]))
    if ((restA as Fields)[key] !== (restB as Fields)[key]) return true;
  for (let i = 0; i < formsA.length; i++) {
    const a = formsA[i];
    const b = formsB[i];
    if (a === undefined || b === undefined) return true;
    if (a === b) continue;
    if (a.id !== b.id) return true;
    const { form: specA, controls: controlsA, ...docA } = a.doc;
    const { form: specB, controls: controlsB, ...docB } = b.doc;
    for (const key of new Set([...Object.keys(docA), ...Object.keys(docB)]))
      if ((docA as Fields)[key] !== (docB as Fields)[key]) return true;
    if (differsBeyondGeometry(specA as unknown as Fields, specB as unknown as Fields)) return true;
    if (controlsA.length !== controlsB.length) return true;
    for (let j = 0; j < controlsA.length; j++)
      if (
        differsBeyondGeometry(controlsA[j] as unknown as Fields, controlsB[j] as unknown as Fields)
      )
        return true;
  }
  // Only geometry moved. It matters only if something reads it.
  for (const text of projectText([after.forms, after.userControls, after.modules, after.records]))
    if (READS_GEOMETRY.test(text)) {
      dbg("geometry edit; a code or formula reads geometry, so it boots");
      return true;
    }
  dbg("geometry-only edit: values kept, no boot");
  return false;
}
