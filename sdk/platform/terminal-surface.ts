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
  readonly onReady: (size: TerminalSurfaceSize) => void;
  readonly onError: (message: string) => void;
}

const encoder = new TextEncoder();

export class TerminalSurface {
  readonly #terminal;
  readonly #resizeObserver: ResizeObserver;
  #disposed = false;
  #terminalDisposed = false;
  #failed = false;

  constructor(host: HTMLElement, state: TerminalSurfaceState, events: TerminalSurfaceEvents) {
    this.#terminal = createRawXtermTerminal(state);
    this.#terminal.onData((text) => {
      if (!this.#disposed && !this.#failed) events.onData(encoder.encode(text));
    });
    this.#terminal.onResize((cols, rows) => {
      if (!this.#disposed && !this.#failed) events.onResize({ cols, rows });
    });
    this.#resizeObserver = new ResizeObserver(() => {
      if (!this.#disposed && !this.#failed) this.#terminal.fit();
    });
    try {
      this.#terminal.open(host);
      this.#resizeObserver.observe(host);
      queueMicrotask(() => {
        if (!this.#disposed && !this.#failed) {
          events.onReady({ cols: this.#terminal.cols, rows: this.#terminal.rows });
        }
      });
    } catch (error) {
      this.#terminal.dispose();
      this.#terminalDisposed = true;
      this.#failed = true;
      const message = error instanceof Error ? error.message : String(error);
      queueMicrotask(() => {
        if (!this.#disposed) events.onError(message);
      });
    }
  }

  command(action: TerminalSurfaceAction): TerminalSurfaceSize | undefined {
    if (this.#disposed || this.#failed) return;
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
    if (this.#disposed) return;
    this.#disposed = true;
    this.#resizeObserver.disconnect();
    if (!this.#terminalDisposed) {
      this.#terminalDisposed = true;
      this.#terminal.dispose();
    }
  }
}
