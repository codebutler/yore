// Form — a Window with a lifecycle: loaded once, shown or shown as a dialog,
// closed. What a VB form was, as toolkit API any program uses; Wrench's
// designed forms are Forms (the runtime adopts one per load).

/**
 * A window that loads once, shows (or shows as a dialog) and closes: build
 * its content in its Load handler, show it with `show()`, or ask something
 * with `showDialog()` — which waits for the answer `close(result)` gives.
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
import type { DrawingThread } from "../platform/drawing/thread.ts";
import type { ProgramContext } from "../std/program-context.ts";
import type { UiEnvironment } from "../platform/ui-environment.ts";
import type { WidgetEventResponse } from "../platform/renderer/types.ts";
import { flagLog } from "../platform/perf-debug.ts";
import { Window, type WindowOptions } from "./internal/widgets/window.ts";
import {
  Widget,
  type MouseSample,
  type PressSample,
  type ResizeSample,
} from "./internal/widgets/widget.ts";

/** A window that loads once, shows (or shows as a dialog) and closes. */
export class Form extends Window {
  #loaded = false;
  #closed = false;
  readonly #load: ((arg: JsonValue) => void)[] = [];
  readonly #unload: (() => void)[] = [];
  #answer: ((result: JsonValue) => void) | null = null;
  #surface: Widget | null = null;
  #surfacePress = false;
  readonly #click: ((sample: PressSample) => WidgetEventResponse | void | Promise<void>)[] = [];
  readonly #doubleClick: ((sample: PressSample) => WidgetEventResponse | void | Promise<void>)[] =
    [];
  readonly #mouse = new Map<"down" | "up" | "move", ((sample: MouseSample) => void)[]>();

  /** Makes a form: `Form.new()`, or with frame switches
   *  (`{"frame": {"name": "prefs", "noResize": true}}`). */
  constructor(options?: WindowOptions) {
    super(options);
    this.onCloseRequest(() => this.close());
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
      if (!own || !this.#mouse.has(event.phase as "down" | "up" | "move")) return;
      if (event.phase !== "down" && event.phase !== "up" && event.phase !== "move") return;
      const at = widget.lifecycle === "mounted" ? widget.measure() : event.bounds;
      let response: WidgetEventResponse | undefined;
      const sample: MouseSample = {
        button:
          event.phase === "move"
            ? null
            : ((["left", "middle", "right"][event.button] as MouseSample["button"]) ?? null),
        buttons: ([1, 4, 2] as const).flatMap((bit, i) =>
          event.buttons & bit
            ? [["left", "middle", "right"][i] as NonNullable<MouseSample["button"]>]
            : [],
        ),
        x: Math.round(event.clientX - at.left),
        y: Math.round(event.clientY - at.top),
        ...event.modifiers,
        preventDefault: () => {
          response ??= { type: "prevent-default" };
        },
        consume: () => {
          response = { type: "consume" };
        },
      };
      for (const handler of this.#mouse.get(event.phase) ?? []) handler(sample);
      return response;
    });
    widget.onClick((event) => {
      if (this.#surface !== widget || !this.#surfacePress || event.id !== widget.id) return;
      const at = widget.lifecycle === "mounted" ? widget.measure() : event.bounds;
      const sample = {
        ...event,
        x: Math.round(event.clientX - at.left),
        y: Math.round(event.clientY - at.top),
      };
      for (const handler of this.#click) void handler(sample);
    });
    widget.onDoubleClick((event) => {
      if (this.#surface !== widget || !this.#surfacePress || event.id !== widget.id) return;
      const at = widget.lifecycle === "mounted" ? widget.measure() : event.bounds;
      const sample = {
        ...event,
        x: Math.round(event.clientX - at.left),
        y: Math.round(event.clientY - at.top),
      };
      for (const handler of this.#doubleClick) void handler(sample);
    });
    return this;
  }

  override onClick(
    handler: (sample: PressSample) => WidgetEventResponse | void | Promise<void>,
  ): this {
    this.#click.push(handler);
    super.onClick((sample) => (this.#surface === null ? handler(sample) : undefined));
    return this;
  }

  override onDoubleClick(
    handler: (sample: PressSample) => WidgetEventResponse | void | Promise<void>,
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

  override onResize(handler: (sample: ResizeSample) => WidgetEventResponse | void): this {
    return super.onResize((sample) =>
      this.#surface === null || sample.id === this.id ? handler(sample) : undefined,
    );
  }

  /**
   * Loads the form: its Load handlers run, once. `arg` is what they get
   * (showDialog's argument).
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
  load(arg: JsonValue = null): this {
    if (this.#loaded || this.#closed) return this;
    this.#loaded = true;
    for (const fn of this.#load) fn(arg);
    return this;
  }

  /** Whether the form is loaded (its Load has run and it is not closed). */
  isLoaded(): boolean {
    return this.#loaded;
  }

  /** Shows the form, loading it first. The code after it runs at once. */
  override show(
    owner: Window | null = null,
    signal?: AbortSignal,
    drawing?: DrawingThread,
    program?: ProgramContext,
    environment?: UiEnvironment,
  ): this {
    this.load();
    return this.present(
      owner,
      { sheet: false, center: true },
      signal,
      drawing,
      program,
      environment,
    );
  }

  /**
   * Loads the form with `arg`, shows it as a dialog on the program's window
   * and waits: the answer is what `close(result)` passed — null when the
   * user closed it. Like `show`, it goes to the window host of
   * `environment` (the program's, supplied for it), else of its owner's.
   */
  showDialog(
    arg: JsonValue = null,
    owner: Window | null = null,
    environment?: UiEnvironment,
  ): Promise<JsonValue> {
    if (this.#loaded) throw new Error("the form is already loaded: close() it first");
    const answer = new Promise<JsonValue>((resolve) => (this.#answer = resolve));
    this.load(arg);
    // A dialog closed by its own Load never shows.
    if (this.#loaded)
      this.present(
        owner,
        { sheet: owner !== null, center: true },
        undefined,
        undefined,
        undefined,
        environment,
      );
    return answer;
  }

  /** Hides the form. It stays loaded: its controls keep their values. */
  hide(): this {
    return this.setVisibility(false);
  }

  /**
   * Closes the form: its Unload handlers run, then its window goes. A
   * dialog's showDialog answers `result` (null when none is given).
   */
  close(result: JsonValue = null): this {
    if (this.#closed) return this;
    if (this.#loaded) for (const fn of this.#unload) fn();
    this.#loaded = false;
    this.#closed = true;
    const answer = this.#answer;
    this.#answer = null;
    this.dispose();
    answer?.(result);
    return this;
  }

  /** The form is loading: set it up here. It gets showDialog's argument. */
  onLoad(handler: (arg: JsonValue) => void): this {
    this.#load.push(handler);
    return this;
  }

  /** The form is closing (close(), or its close box). */
  onUnload(handler: () => void): this {
    this.#unload.push(handler);
    return this;
  }
}
