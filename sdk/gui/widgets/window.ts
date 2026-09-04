import type { Dispose, WidgetNode } from "../widget-kernel.ts";
import { signal, type ReadSignal } from "../reactive.ts";
import { buildApplicationWindow } from "../internal/window-frame/application-window.ts";
import { WindowFramePolicyController } from "../internal/window-frame/policy-controller.ts";
import type {
  WindowFrameBooleanSource,
  WindowFrameCommand,
  WindowFrameCommandResult,
  WindowFrameEventSink,
  WindowFrameGeometry,
  WindowFrameIdentity,
  WindowFrameKeyHandler,
  WindowFrameOptions,
  WindowFramePositionClamp,
  WindowFrameTitleEdit,
} from "../../platform/renderer/window-frame-contract.ts";
import type { Rect } from "../../platform/renderer/types.ts";
import type { WindowBody } from "./window-body.ts";
import { Widget } from "./widget.ts";

export interface WindowOptions {
  readonly frame: WindowFrameOptions;
  readonly visible?: ReadSignal<boolean>;
}

/** The semantic application-window root and its typed frame API. */
export class Window extends Widget {
  readonly body: WindowBody;
  readonly visible: ReadSignal<boolean>;
  readonly #policy: WindowFramePolicyController;

  constructor(options: WindowOptions) {
    super("application-window", "window");
    const parts = buildApplicationWindow(this, options.frame);
    this.body = parts.body;
    this.visible = options.visible ?? signal(true);
    this.#policy = new WindowFramePolicyController({
      command: (command) => this.#rendererCommand(command),
    });
    this.onWindowFrameEvent(({ event }) => this.#policy.emit(event));
  }

  /** Ordinary fluent composition always appends to the isolated body. */
  override child(child: WidgetNode): this {
    this.body.child(child);
    return this;
  }

  override addChildren(children: readonly WidgetNode[]): this {
    for (const child of children) this.body.child(child);
    return this;
  }

  override children(children: readonly WidgetNode[]): this {
    return this.addChildren(children);
  }

  title(value: string | null): this {
    this.#command({ type: "set-title", title: value });
    return this;
  }

  onKey(handler: WindowFrameKeyHandler | null): this {
    this.#command({ type: "set-key-handler", handler });
    return this;
  }

  override activate(): this {
    this.#command({ type: "activate" });
    return this;
  }

  override rect(): Rect {
    const result = this.#command({ type: "read-frame" });
    if (result.type !== "frame") throw new Error("window frame returned no frame");
    const { left, top, width, height } = result.frame;
    return { left, top, right: left + width, bottom: top + height, width, height };
  }

  setHeight(height: number): this {
    return this.setGeometry({ height });
  }

  moveTo(left: number, top: number, durationMs = 0): Promise<void> {
    const result = this.#command({ type: "move-to", left, top, durationMs });
    return result.type === "completion" ? result.completion : Promise.resolve();
  }

  beginTitleEdit(edit: WindowFrameTitleEdit): Dispose {
    const result = this.#command({ type: "begin-title-edit", edit });
    return result.type === "title-edit" ? result.dispose : () => {};
  }

  onFrameEvent(event: WindowFrameEventSink): Dispose {
    return this.#policy.onEvent(event);
  }

  configure(identity: WindowFrameIdentity): this {
    this.#command({ type: "configure", identity });
    return this;
  }

  reveal(sheetOwnsAppear: boolean): this {
    this.#command({ type: "reveal", sheetOwnsAppear });
    return this;
  }

  setGeometry(geometry: WindowFrameGeometry): this {
    this.#command({ type: "set-geometry", geometry });
    return this;
  }

  setBodySize(width: number, height: number): this {
    this.#command({ type: "set-body-size", width, height });
    return this;
  }

  applyHeight(height: number): this {
    this.#command({ type: "apply-height", height });
    return this;
  }

  setActive(active: boolean): this {
    this.#command({ type: "set-active", active });
    return this;
  }

  toggleCollapse(): this {
    this.#command({ type: "toggle-collapse" });
    return this;
  }

  setDragClamp(clamp: WindowFramePositionClamp | null): this {
    this.#command({ type: "set-drag-clamp", clamp });
    return this;
  }

  setSnapToGrid(source: WindowFrameBooleanSource | null): this {
    this.#command({ type: "set-snap-to-grid", source });
    return this;
  }

  paperSkin(): this {
    return this.paint({ recipe: "paper-window" });
  }

  #command(command: WindowFrameCommand): WindowFrameCommandResult {
    return this.#policy.command(command);
  }

  #rendererCommand(command: WindowFrameCommand): WindowFrameCommandResult {
    const result = this.invokeRenderer({ type: "window-frame", id: this.id, command });
    if (result.type === "none") return result;
    if (result.type !== "window-frame") throw new Error("renderer returned no window-frame result");
    return result.result;
  }
}
