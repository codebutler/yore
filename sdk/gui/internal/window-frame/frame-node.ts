import { widgetKernel } from "../widget-kernel-access.ts";
import type { WidgetNode, WindowDialogKernelHooks, WindowKeyHandler } from "../../widget-kernel.ts";
import type { MountedWindowStateTransition } from "../mounted-window-state.ts";
import type {
  WindowFrameCommand,
  WindowFrameCommandResult,
  WindowFrameProjectionState,
} from "../../../platform/renderer/window-frame-contract.ts";
import { Widget } from "../widgets/widget.ts";

const frameNodes = new WeakMap<WidgetNode, WindowFrameNode>();

/**
 * The frame realized around a semantic Window's content.
 *
 * Private to `sdk/gui` and its tests: application code composes the Window and
 * calls its typed frame API, and never holds the frame node itself.
 */
export function windowFrameNode(content: WidgetNode): WindowFrameNode {
  const frame = frameNodes.get(content);
  if (!frame) throw new Error("widget is not the content root of a window frame");
  return frame;
}

/** Record the frame that owns this content root, for sdk-internal lookup. */
export function registerWindowFrameNode(content: WidgetNode, frame: WindowFrameNode): void {
  frameNodes.set(content, frame);
}

export interface WindowFrameNodeHooks {
  /** Postcommit reactive publication, forwarded to the semantic Window. */
  readonly publishState: (revision: number) => void;
  /** Dialog/window-policy hooks read by the kernel (initial focus, Escape fallback). */
  readonly dialogHooks?: WindowDialogKernelHooks;
}

/**
 * The renderer-realized frame around a semantic Window's content.
 *
 * The frame — not the content — is the mounted root the kernel admits window
 * state on, so this node owns every id-keyed frame seam (renderer commands,
 * accepted projection state, publication). It is private to `sdk/gui`: the
 * program-facing object is `Window`, which holds one of these and exposes the
 * typed frame API. Its public methods are thin wrappers over the kernel's
 * protected window-state hooks, which only a WidgetNode subclass may call.
 */
export class WindowFrameNode extends Widget {
  readonly #hooks: WindowFrameNodeHooks;

  constructor(hooks: WindowFrameNodeHooks) {
    super("application-window", "window");
    this.#hooks = hooks;
  }

  /** Send one typed frame command to the renderer that realized this frame. */
  sendCommand(command: WindowFrameCommand): WindowFrameCommandResult {
    const read = command.type === "read-frame" || command.type === "read-authored-geometry";
    const result = read
      ? this.invokeRendererResult({ type: "window-frame", id: this.id, command })
      : this.invokeRenderer({ type: "window-frame", id: this.id, command });
    if (command.type === "set-title") this.#publishResponsiveness();
    if (result.type === "none") return result;
    if (result.type !== "window-frame") throw new Error("renderer returned no window-frame result");
    return result.result;
  }

  #content: WidgetNode | null = null;

  /** The window's content: it hears the keys typed into the window while
   *  nothing inside it has the focus, as it hears its children's. */
  setContent(content: WidgetNode): void {
    this.#content = content;
  }

  override _rootKeyTarget(): WidgetNode | null {
    return this.#content;
  }

  override _windowDialogHooks(): WindowDialogKernelHooks | null {
    return this.#hooks.dialogHooks ?? null;
  }

  /** The window's key handler (null: none). The content hears a key first, as a
   *  stroke, so a window command on the chord runs before this handler; the
   *  handler hears only a key no command or focused widget took. */
  setKeyHandler(handler: WindowKeyHandler | null): void {
    this.setWindowKeyHandler(handler);
  }

  readState(): Readonly<WindowFrameProjectionState> {
    return this.readMountedWindowState();
  }

  reviseState(
    patch: Partial<WindowFrameProjectionState>,
    onAccepted?: () => void,
    onCommitted?: (transition: MountedWindowStateTransition) => void,
  ): MountedWindowStateTransition {
    return this.reviseMountedWindowState(patch, onAccepted, onCommitted);
  }

  captureState(): MountedWindowStateTransition {
    return this.captureMountedWindowState();
  }

  stateRevision(): number {
    return this.mountedWindowStateRevision();
  }

  #publishResponsiveness(): void {
    const busy = this.readState().notResponding;
    const nodes = [...this.childNodes];
    let title = "";
    for (const node of nodes) {
      if (node.kind === "window-title-label") {
        title = widgetKernel(node).state.content.windowTitleLabel ?? "";
        title += node.childNodes
          .map((child) => widgetKernel(child).state.content.text ?? "")
          .join("");
        break;
      }
      if (node.kind !== "window-body") nodes.push(...node.childNodes);
    }
    this.semantics({
      busy,
      label: busy
        ? `${title || this.state.content.windowFrame?.name || "Window"} (Not Responding)`
        : undefined,
    });
  }

  override _publishWindowFrameState(revision: number): void {
    this.#publishResponsiveness();
    this.#hooks.publishState(revision);
  }
}
