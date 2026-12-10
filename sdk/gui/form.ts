// Form — a Window with a lifecycle: loaded once, shown or shown as a dialog,
// closed. What a VB form was, as toolkit API any program uses; Wrench's
// designed forms are Forms (the runtime adopts one per load).

/**
 * A window that loads once, shows (or shows as a dialog) and closes: build
 * its content in its Load handler, show it with `show()`, or ask something
 * with `showDialog()` — which waits for the answer `close(result)` gives.
 * Both wait for Load to finish before the window appears (a Load handler
 * may be async: it may wait for a file or a dialog), and a Load that fails
 * leaves the form unshown.
 * Its frame switches are the window's (`Form.new({"frame": {"noResize":
 * true}})`). The close box closes it (Unload runs first). A closed form is
 * done: make another to show it again.
 *
 * @example
 * ```wren
 * import "gui/form" for Form
 * var form = Form.new().title("Hello")
 * form.load()
 * System.print([form.isLoaded(), form.title]) //> [true, Hello]
 * form.close()
 * System.print(form.isLoaded()) //> false
 * ```
 *
 * @wren-service
 */

import type { JsonValue } from "../std/json-value.ts";
import { requiredItem } from "../std/array.ts";
import type { DrawingThread } from "../platform/drawing/thread.ts";
import type { ProgramContext } from "../std/program-context.ts";
import type { UiEnvironment } from "../platform/ui-environment.ts";
import type { WidgetEventResponse } from "../platform/renderer/types.ts";
import { flagLog } from "../platform/perf-debug.ts";
import { windowSystem } from "./internal/window-system.ts";
import { inLoad, withLoadContext } from "./internal/load-context.ts";
import { dragging } from "./internal/drag-drop.ts";
import { Window, type WindowOptions } from "./internal/widgets/window.ts";
import {
  Widget,
  deliverMouseSample,
  type MouseSample,
  type PressSample,
  type ResizeSample,
} from "./internal/widgets/widget.ts";
import { Listeners } from "./internal/listeners.ts";

/** A window that loads once, shows (or shows as a dialog) and closes. */
export class Form extends Window {
  #loaded = false;
  #closed = false;
  #isClosed(): boolean {
    return this.#closed;
  }
  readonly #load = new Listeners<(arg: JsonValue) => void | Promise<void>>();
  /** The load under way (or done): every Load handler, one after another. */
  #loading: Promise<void> | null = null;
  readonly #unload = new Listeners<() => void | Promise<void>>();
  /** The close under way: its Unload handlers, one after another. */
  #closing: Promise<this> | null = null;
  #answer: ((result: JsonValue) => void) | null = null;
  #surface: Widget | null = null;
  #surfacePress = false;
  readonly #click: (
    | ((sample: PressSample) => WidgetEventResponse)
    | ((sample: PressSample) => void)
    | ((sample: PressSample) => Promise<void>)
  )[] = [];
  readonly #doubleClick: (
    | ((sample: PressSample) => WidgetEventResponse)
    | ((sample: PressSample) => void)
    | ((sample: PressSample) => Promise<void>)
  )[] = [];
  readonly #mouse = new Map<"down" | "up" | "move", ((sample: MouseSample) => void)[]>();

  /** Makes a form: `Form.new()`, or with frame switches
   *  (`{"frame": {"name": "prefs", "noResize": true}}`). */
  constructor(options?: WindowOptions) {
    super(options);
    // The close box has no caller to tell: a failing Unload handler's error
    // is its own (a Wren block's is reported as the block's error).
    this.onCloseRequest(() => void this.close().catch(() => {}));
    // A form disposed without close() (its owner closed, its sheet went with
    // it) still closes: its Unload runs, as for the close box. A dialog then
    // answers null — at once if no Unload has to run.
    this.own(() => {
      if (this.#loaded && !this.#closed && !this.#closing) {
        void this.close().catch(() => {});
        return;
      }
      const answer = this.#answer;
      this.#answer = null;
      answer?.(null);
    });
  }

  /**
   * The widget behind the form's own content. Once set, the form's Click,
   * DoubleClick, MouseDown, MouseUp and MouseMove are that surface's own:
   * a press or pointer on a child belongs to the child, not the form.
   */
  formSurface(widget: Widget): this {
    this.#surface = widget;
    widget.onPointer((event) => {
      if (this.#surface !== widget) return;
      const own = event.id === widget.id;
      flagLog(
        "yore.gui.formSurfaceDebug",
        "form-surface",
        own ? (event.phase === "down" ? "armed" : "counted") : "not-own",
        event.id,
      );
      if (event.phase === "down") this.#surfacePress = own;
      if (dragging(widget)) return;
      if (!own || !this.#mouse.has(event.phase as "down" | "up" | "move")) return;
      if (event.phase !== "down" && event.phase !== "up" && event.phase !== "move") return;
      return deliverMouseSample(event, event.phase, event.bounds, (sample) => {
        for (const handler of this.#mouse.get(event.phase as "down" | "up" | "move") ?? [])
          handler(sample);
      });
    });
    widget.onClick((event) => {
      if (this.#surface !== widget || !this.#surfacePress || event.id !== widget.id) return;
      const sample = {
        ...event,
        x: Math.round(event.clientX - event.bounds.left),
        y: Math.round(event.clientY - event.bounds.top),
      };
      for (const handler of this.#click) void handler(sample);
    });
    widget.onDoubleClick((event) => {
      if (this.#surface !== widget || !this.#surfacePress || event.id !== widget.id) return;
      const sample = {
        ...event,
        x: Math.round(event.clientX - event.bounds.left),
        y: Math.round(event.clientY - event.bounds.top),
      };
      for (const handler of this.#doubleClick) void handler(sample);
    });
    return this;
  }

  override onClick(
    handler:
      | ((sample: PressSample) => WidgetEventResponse)
      | ((sample: PressSample) => void)
      | ((sample: PressSample) => Promise<void>),
  ): this {
    this.#click.push(handler);
    super.onClick((sample) => (this.#surface === null ? handler(sample) : undefined));
    return this;
  }

  override onDoubleClick(
    handler:
      | ((sample: PressSample) => WidgetEventResponse)
      | ((sample: PressSample) => void)
      | ((sample: PressSample) => Promise<void>),
  ): this {
    this.#doubleClick.push(handler);
    super.onDoubleClick((sample) => (this.#surface === null ? handler(sample) : undefined));
    return this;
  }

  override onMouseDown(handler: (sample: MouseSample) => void): this {
    return this.#onSurfaceMouse("down", handler);
  }

  override onMouseUp(handler: (sample: MouseSample) => void): this {
    return this.#onSurfaceMouse("up", handler);
  }

  override onMouseMove(handler: (sample: MouseSample) => void): this {
    return this.#onSurfaceMouse("move", handler);
  }

  #onSurfaceMouse(phase: "down" | "up" | "move", handler: (sample: MouseSample) => void): this {
    const handlers = this.#mouse.get(phase) ?? [];
    handlers.push(handler);
    this.#mouse.set(phase, handlers);
    const run = (sample: MouseSample) => {
      if (this.#surface === null) handler(sample);
    };
    if (phase === "down") super.onMouseDown(run);
    else if (phase === "up") super.onMouseUp(run);
    else super.onMouseMove(run);
    return this;
  }

  override onResize(
    handler: ((sample: ResizeSample) => WidgetEventResponse) | ((sample: ResizeSample) => void),
  ): this {
    return super.onResize((sample) =>
      this.#surface === null || sample.id === this.id ? handler(sample) : undefined,
    );
  }

  /**
   * Loads the form: its Load handlers run, once, one after another, each
   * finishing (an async one included) before the next. `arg` is what they
   * get (showDialog's argument). Settles when the last has finished; a
   * failing handler fails the load ("Load failed"), and the ones after it
   * do not run.
   *
   * @example
   * ```wren
   * import "gui/form" for Form
   * var form = Form.new()
   * form.onLoad {|e| System.print("loading %(e.arg)") }
   * form.load(3) //> loading 3
   * form.load(4)
   * ```
   */
  async load(arg: JsonValue = null): Promise<this> {
    if (this.#closed || this.#closing) return this;
    // Called from inside its own Load (a handler that loads the form): the
    // load under way is that handler's caller, so waiting for it would wait
    // for itself. It answers at once. Any other caller waits for the load.
    if (inLoad(this)) return this;
    if (!this.#loading) {
      this.#loaded = true;
      this.#loading = (async () => {
        // The handlers there when the load began, each called inside this
        // form's Load (load-context.ts).
        for (const fn of this.#load.values()) {
          if (this.#closed) return;
          try {
            await withLoadContext([this], () => fn(arg));
          } catch (cause) {
            // A Load that failed leaves nothing to show or unload: the form
            // is done (one-shot), and its Unload does not run.
            this.#loaded = false;
            const failure = new Error("Load failed", { cause });
            try {
              await this.close();
            } catch (cleanup) {
              throw new AggregateError([failure, cleanup], "Form load and cleanup failed");
            }
            throw failure;
          }
        }
      })();
    }
    await this.#loading;
    return this;
  }

  /** The show or showDialog whose load is under way: its own Load may put
   *  the form up first (`presented`), and then the outer call does not. */
  #pending: { presented: boolean; readonly dialog: boolean } | null = null;

  /** Whether the form is loaded (its Load has run and it is not closed). */
  isLoaded(): boolean {
    return this.#loaded;
  }

  /**
   * Shows the form, loading it first: it appears once its Load has
   * finished, and the call settles once it is on the desktop, so the code
   * after it finds the form's controls there. A Load that fails leaves it
   * unshown, and the call fails too; one that closes the form shows nothing.
   * Called from inside its own Load, it shows the form at once.
   */
  override async show(
    owner: Window | null = null,
    signal?: AbortSignal,
    drawing?: DrawingThread,
    program?: ProgramContext,
    environment?: UiEnvironment,
  ): Promise<this> {
    if (this.#closed || this.#closing)
      throw new Error("the form was closed: make another to show it again");
    const present = () =>
      this.present(owner, { sheet: false, center: true }, signal, drawing, program, environment);
    if (inLoad(this)) {
      // Inside its own Load: up at once, and the outer call is told. Under a
      // showDialog the dialog is how it shows: nothing more here.
      const outer = this.#pending;
      if (!outer?.dialog) {
        if (outer) outer.presented = true;
        present();
      }
    } else if (!this.#loading) {
      const pending = { presented: false, dialog: false };
      this.#pending = pending;
      try {
        await this.load();
      } finally {
        if (this.#pending === pending) this.#pending = null;
      }
      if (this.#isClosed()) return this;
      if (!pending.presented) present();
    } else {
      // Loaded (or loading) already: wait for the load, then show it.
      await this.load();
      if (this.#isClosed()) return this;
      present();
    }
    await windowSystem(this).opened();
    return this;
  }

  /**
   * Loads the form with `arg`, shows it as a dialog and waits: the answer is
   * what `close(result)` passed — null when the user closed it. It is a
   * sheet on the program's window, which it blocks; with no window to sheet
   * onto, a modal on the whole desktop. Like `show`, it goes to the window
   * host of `environment` (the program's, supplied for it), else of its
   * owner's.
   */
  async showDialog(
    arg: JsonValue = null,
    owner: Window | null = null,
    environment?: UiEnvironment,
    drawing?: DrawingThread,
    program?: ProgramContext,
  ): Promise<JsonValue> {
    if (this.#closed || this.#closing)
      throw new Error("the form was closed: make another to show it again");
    const inside = inLoad(this);
    // From inside its own Load it becomes a dialog at once.
    if (this.#loaded && !inside) throw new Error("the form is already loaded: close() it first");
    if (this.#answer) throw new Error("the form is already a dialog");
    const answer = new Promise<JsonValue>((resolve) => (this.#answer = resolve));
    const present = () =>
      this.present(
        owner,
        { sheet: owner !== null, modal: owner === null, center: true },
        undefined,
        drawing,
        program,
        environment,
      );
    if (inside) {
      // Under an outer show: the dialog is how it shows, and only once.
      if (this.#pending) this.#pending.presented = true;
      present();
      return answer;
    }
    const pending = { presented: false, dialog: true };
    this.#pending = pending;
    try {
      await this.load(arg);
    } catch (error) {
      // A Load that failed: no dialog, and nothing to answer.
      this.#answer = null;
      throw error;
    } finally {
      if (this.#pending === pending) this.#pending = null;
    }
    // A dialog closed by its own Load never shows.
    if (!this.#isClosed() && !pending.presented) present();
    return answer;
  }

  /** Whether the form is shown as a dialog: from showDialog until it closes. */
  isDialog(): boolean {
    return this.#answer !== null;
  }

  /** Hides the form. It stays loaded: its controls keep their values. */
  hide(): this {
    this.conceal();
    return this;
  }

  /**
   * Closes the form: its Unload handlers run, one after another, each
   * finishing (an async one included) before the next, then its window
   * goes, the way a window closes on its desktop (a dialog's sheet slides
   * away). A dialog's showDialog answers `result` (null when none is
   * given). It always closes: a failing handler does not stop the ones
   * after it or the close, and the call then fails ("Unload failed").
   * Called from inside its own Unload, it answers at once. Handlers that
   * finish at once close the form before the call returns.
   */
  close(result: JsonValue = null): Promise<this> {
    if (this.#closed) return Promise.resolve(this);
    // From inside its own Unload: the close under way is that handler's
    // caller, so waiting for it would wait for itself.
    if (this.#closing) return inLoad(this) ? Promise.resolve(this) : this.#closing;
    const handlers = this.#loaded ? this.#unload.values() : [];
    let failure: { cause: unknown } | null = null;
    const finish = (): this => {
      this.#loaded = false;
      this.#closed = true;
      this.#closing = null;
      const answer = this.#answer;
      this.#answer = null;
      this.leave();
      answer?.(result);
      if (failure) throw new Error("Unload failed", failure);
      return this;
    };
    // Each handler inside this form's Unload (load-context.ts covers a
    // form's Unload as its Load); synchronous ones in this call.
    const from = (i: number): this | Promise<this> => {
      for (; i < handlers.length; i++) {
        let ran: void | Promise<void>;
        try {
          ran = withLoadContext([this], requiredItem(handlers, i));
        } catch (cause) {
          failure ??= { cause };
          continue;
        }
        if (ran instanceof Promise) {
          const next = i + 1;
          return ran.then(
            () => from(next),
            (cause: unknown) => {
              failure ??= { cause };
              return from(next);
            },
          );
        }
      }
      return finish();
    };
    // Closing from the first handler on: a close() it makes (from inside
    // its own Unload) answers at once instead of starting another.
    let resolve!: (form: this) => void;
    let reject!: (error: unknown) => void;
    const closing = new Promise<this>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    // Marked handled here: a caller that awaits the close still sees it.
    closing.catch(() => {});
    this.#closing = closing;
    try {
      const done = from(0);
      if (done instanceof Promise) done.then(resolve, reject);
      else resolve(done);
    } catch (error) {
      this.#closing = null;
      reject(error);
    }
    return closing;
  }

  /** Whether the form was closed: from `close()` on — while its Unload
   *  handlers run and while its window may still be leaving the desktop. */
  override isClosed(): boolean {
    return this.#closed || this.#closing !== null || super.isClosed();
  }

  /** The form is loading: set it up here. It gets showDialog's argument. A
   *  handler may be async: the form shows once it has finished. */
  onLoad(handler: (arg: JsonValue) => void | Promise<void>): this {
    this.#load.add(handler);
    return this;
  }

  /** The form is closing (close(), or its close box). A handler may be
   *  async: the window goes once it has finished. */
  onUnload(handler: () => void | Promise<void>): this {
    this.#unload.add(handler);
    return this;
  }
}
