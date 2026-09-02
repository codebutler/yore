// Semantic byte-duplex terminal. The renderer privately owns xterm.js and
// exposes only byte input/output, terminal geometry, focus, and fitting.

import type {
  TerminalSurfaceAction,
  TerminalSurfaceSize,
  TerminalSurfaceState,
} from "../../platform/renderer/types.ts";
import { Widget } from "./widget.ts";

export type TerminalSurfaceOptions = TerminalSurfaceState;

export class TerminalSurface extends Widget {
  constructor(options: TerminalSurfaceOptions) {
    super("terminal-surface");
    this.content({ terminalSurface: options });
    this.grow().minW(0).minH(0).relative().clip();
  }

  #command(action: TerminalSurfaceAction): TerminalSurfaceSize | undefined {
    if (this.lifecycle !== "mounted") {
      if (action.type === "fit") throw new Error("terminal surface is not mounted");
      return;
    }
    const response = this.invokeRenderer({ type: "terminal-surface", id: this.id, action });
    if (response.type === "none") return;
    if (response.type === "terminal-size") return response.size;
    throw new Error("renderer returned an unexpected terminal-surface value");
  }

  write(bytes: Uint8Array): this {
    this.#command({ type: "write", bytes });
    return this;
  }

  fit(): TerminalSurfaceSize {
    const size = this.#command({ type: "fit" });
    if (!size) throw new Error("renderer did not return terminal geometry");
    return size;
  }

  focusTerminal(): this {
    this.#command({ type: "focus" });
    return this;
  }

  onData(handler: (bytes: Uint8Array) => void): this {
    return this.onTerminalDataEvent((event) => handler(event.bytes));
  }

  onTerminalResize(handler: (size: TerminalSurfaceSize) => void): this {
    return this.onTerminalResizeEvent((event) => handler(event.size));
  }

  onReady(handler: (size: TerminalSurfaceSize) => void): this {
    return this.onTerminalReadyEvent((event) => handler(event.size));
  }

  onError(handler: (message: string) => void): this {
    return this.onTerminalErrorEvent((event) => handler(event.message));
  }
}
