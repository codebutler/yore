// Form — transitional Window subclass kept until Wrench flips to Window in
// Slice 4. All lifecycle (Load, Unload, show, showDialog, hide, close) now
// lives on Window; Form adds only formSurface, the surface-filtered mouse
// overrides, center start position, and its FormLoadEvent/FormUnloadEvent
// event declarations.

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
import type { WidgetEventResponse } from "../platform/renderer/types.ts";
import { flagLog } from "../platform/perf-debug.ts";
import { dragging } from "./internal/drag-drop.ts";
import { Window, type WindowOptions } from "./internal/widgets/window.ts";
import {
  Widget,
  deliverMouseSample,
  type MouseSample,
  type PressSample,
  type ResizeSample,
} from "./internal/widgets/widget.ts";

/** A window that loads once, shows (or shows as a dialog) and closes. */
export class Form extends Window {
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
    this.startPosition("center");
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

  /** The form is loading: set it up here. It gets showDialog's argument. A
   *  handler may be async: the form shows once it has finished. */
  override onLoad(handler: (arg: JsonValue) => void | Promise<void>): this {
    return super.onLoad(handler);
  }

  /** The form is closing (close(), or its close box). A handler may be
   *  async: the window goes once it has finished. */
  override onUnload(handler: () => void | Promise<void>): this {
    return super.onUnload(handler);
  }
}
