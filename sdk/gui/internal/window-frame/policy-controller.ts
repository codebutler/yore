import type {
  WindowFrameCommand,
  WindowFrameCommandHandler,
  WindowFrameCommandResult,
  WindowFrameEvent,
  WindowFrameEventSink,
} from "../../../platform/renderer/window-frame-contract.ts";
import type { Dispose } from "../../widget-kernel.ts";
import { Listeners } from "../listeners.ts";

export interface WindowFramePolicyControllerOptions {
  readonly command: WindowFrameCommandHandler;
  readonly event?: WindowFrameEventSink;
}

/**
 * Value-only policy seam for an application-window frame.
 *
 * The controller contains no renderer or host state. A frame widget delegates
 * commands through its typed command handler, while renderer events are
 * fanned out to policy subscribers as immutable contract values.
 */
export class WindowFramePolicyController {
  readonly #command: WindowFrameCommandHandler;
  readonly #events = new Listeners<WindowFrameEventSink>();

  constructor(options: WindowFramePolicyControllerOptions) {
    this.#command = options.command;
    if (options.event) this.#events.add(options.event);
  }

  command(value: WindowFrameCommand): WindowFrameCommandResult {
    return this.#command(value);
  }

  emit(value: WindowFrameEvent): void {
    for (const event of this.#events.values()) event(value);
  }

  onEvent(event: WindowFrameEventSink): Dispose {
    this.#events.add(event);
    return () => this.#events.remove(event);
  }
}
