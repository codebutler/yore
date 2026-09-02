// Renderer-private xterm.js capability for the retained TerminalSurface widget.

import { createRawXtermTerminal } from "./vendors/xterm-terminal.ts";
import type {
  TerminalSurfaceAction,
  TerminalSurfaceSize,
  TerminalSurfaceState,
} from "./renderer/terminal-surface-contract.ts";

export interface TerminalSurfaceEvents {
  readonly onData: (bytes: Uint8Array) => void;
  readonly onResize: (size: TerminalSurfaceSize) => void;
}

const encoder = new TextEncoder();

export class TerminalSurface {
  readonly #terminal;
  readonly #resizeObserver: ResizeObserver;

  constructor(host: HTMLElement, state: TerminalSurfaceState, events: TerminalSurfaceEvents) {
    this.#terminal = createRawXtermTerminal(state);
    this.#terminal.onData((text) => events.onData(encoder.encode(text)));
    this.#terminal.onResize((cols, rows) => events.onResize({ cols, rows }));
    this.#terminal.open(host);
    this.#resizeObserver = new ResizeObserver(() => this.#terminal.fit());
    this.#resizeObserver.observe(host);
  }

  command(action: TerminalSurfaceAction): TerminalSurfaceSize | undefined {
    if (action.type === "write") {
      this.#terminal.write(action.bytes);
      return;
    }
    if (action.type === "focus") {
      this.#terminal.focus();
      return;
    }
    this.#terminal.fit();
    return { cols: this.#terminal.cols, rows: this.#terminal.rows };
  }

  dispose(): void {
    this.#resizeObserver.disconnect();
    this.#terminal.dispose();
  }
}
