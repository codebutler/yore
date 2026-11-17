// Semantic byte-duplex terminal. A shared VT session owns terminal state;
// each renderer paints its closed grid and projects host input.

import type {
  RenderResult,
  TerminalKey,
  TerminalMark,
  TerminalNotification,
  TerminalSearchResult,
  TerminalSurfaceAction,
  TerminalSurfaceOptions,
  TerminalSurfaceSize,
  TerminalSurfaceReady,
  TerminalViewport,
} from "../../../platform/renderer/types.ts";
import { Widget } from "./widget.ts";

export type {
  TerminalSurfaceOptions,
  TerminalKey,
  TerminalMark,
  TerminalNotification,
  TerminalSurfaceSize,
  TerminalSurfaceReady,
  TerminalViewport,
  TerminalSearchResult,
};

/** A key pressed or released in a terminal. */
export interface TerminalKeySample extends TerminalKey {
  /**
   * Takes the key: the terminal does not send it to its program.
   *
   * @wren-local
   */
  consume(): void;
}

/**
 * A terminal: bytes in, bytes out. `write` shows a program's output (escape
 * sequences and all); what the user types arrives as `onData`. Connect the
 * two to a shell, a serial line or a guest machine's console.
 *
 * @example
 * ```wren
 * import "gui/engines" for TerminalSurface
 * var term = TerminalSurface.new()
 * term.onData {|e| term.write(e.bytes) }
 * ```
 *
 * @example
 * ```ts
 * import { TerminalSurface } from "../../sdk/gui/toolkit.ts";
 * const term = new TerminalSurface({ mode: "interactive" });
 * term.onData((bytes) => term.write(bytes)); // a local echo
 * ```
 *
 * @wren-control icon=monitor size=480x280 min=120x60 event=Data
 * @wren-category Engines
 */
export class TerminalSurface extends Widget {
  readonly #options: TerminalSurfaceOptions;
  /** Output written before the terminal was shown: it is shown once ready. */
  #pending: Uint8Array[] = [];
  /** A terminal; an interactive one if no options are given. */
  constructor(options: TerminalSurfaceOptions = { mode: "interactive" }) {
    super("terminal-surface");
    this.#options = options;
    this.content({ terminalSurface: options });
    this.grow().minW(0).minH(0).relative().clip();
    // Tab belongs to the guest shell (completion), not to focus traversal.
    // xterm forwards it regardless of a suppressed default, so before this
    // declaration completion still worked while shared traversal quietly
    // stole focus out of the terminal and every later keystroke was lost.
    // Escape-then-Tab is the escape route; the app's own Ctrl+Tab tab-cycle
    // chord is unaffected, since a chord always belongs to traversal.
    this.tabKey("input");
    // A Tab stop in its own right: its focusable input is private to the
    // renderer, which forwards traversal focus there.
    this.focusStop();
    // A program may write before its terminal is on screen (a banner, a
    // "Connection failed" line): keep that output until the terminal is ready.
    this.onTerminalReadyEvent(() => {
      this.#flush();
    });
  }

  /** Shows the output written before the terminal was mounted, in order. */
  #flush(): void {
    if (this.lifecycle !== "mounted") return;
    const pending = this.#pending;
    this.#pending = [];
    for (const bytes of pending) this.#command({ type: "write", bytes });
  }

  /** In a designer the surface is inert, and its cursor does not blink. */
  protected override designModeChanged(value: boolean): void {
    this.content({
      terminalSurface: value ? { ...this.#options, cursorBlink: false } : this.#options,
    });
    this.inert(value);
  }

  #command(action: TerminalSurfaceAction): RenderResult | undefined {
    if (this.lifecycle !== "mounted") {
      if (action.type === "fit" || action.type.startsWith("read-")) {
        throw new Error("terminal surface is not mounted");
      }
      return;
    }
    return this.invokeRenderer({ type: "terminal-surface", id: this.id, action });
  }

  /** Shows a program's output: text and escape sequences. */
  write(bytes: Uint8Array): this {
    if (this.lifecycle !== "mounted") {
      this.#pending.push(bytes);
      return this;
    }
    this.#flush();
    this.#command({ type: "write", bytes });
    return this;
  }

  /** Fits the rows and columns to the surface's size and returns them. */
  fit(): TerminalSurfaceSize {
    const response = this.#command({ type: "fit" });
    if (response?.type !== "terminal-size")
      throw new Error("renderer did not return terminal geometry");
    return response.size;
  }

  /** Puts the keyboard focus in the terminal. */
  focusTerminal(): this {
    this.#command({ type: "focus" });
    return this;
  }

  /** The shell prompts the terminal has marked, oldest first. */
  marks(): readonly TerminalMark[] {
    const response = this.#command({ type: "read-marks" });
    if (response?.type !== "terminal-marks")
      throw new Error("renderer did not return terminal marks");
    return response.marks;
  }

  /** Which buffer lines show. */
  viewport(): TerminalViewport {
    const response = this.#command({ type: "read-viewport" });
    if (response?.type !== "terminal-viewport") {
      throw new Error("renderer did not return a terminal viewport");
    }
    return response.viewport;
  }

  /** Scrolls so a buffer line is at the top. */
  scrollToLine(line: number): this {
    this.#command({ type: "scroll-to-line", line });
    return this;
  }

  /**
   * Finds `query` in the scrollback: a positive `direction` moves to the next
   * match, a negative one to the previous, 0 searches again from the current
   * match. An empty query clears the search.
   */
  search(query: string, direction = 0): this {
    this.#command({ type: "search", query, direction: Math.sign(direction) as -1 | 0 | 1 });
    return this;
  }

  /** The scrollback search's matches changed: how many, and which is current. */
  onSearchChange(handler: (result: TerminalSearchResult) => void): this {
    return this.onTerminalSearchEvent((event) => {
      handler(event.result);
    });
  }

  /**
   * The user typed (or pasted): the bytes to send to the program.
   *
   * @wren-design
   */
  onData(handler: (bytes: Uint8Array) => void): this {
    return this.onTerminalDataEvent((event) => {
      handler(event.bytes);
    });
  }

  /** The terminal's rows and columns changed. */
  onTerminalResize(handler: (size: TerminalSurfaceSize) => void): this {
    return this.onTerminalResizeEvent((event) => {
      handler(event.size);
    });
  }

  /** The terminal is ready, at this size. */
  onReady(handler: (state: TerminalSurfaceReady) => void): this {
    return this.onTerminalReadyEvent((event) => {
      handler(event.state);
    });
  }

  /** The terminal could not start. */
  onError(handler: (message: string) => void): this {
    return this.onTerminalErrorEvent((event) => {
      handler(event.message);
    });
  }

  /** The program set the window title. */
  onTitle(handler: (title: string) => void): this {
    return this.onTerminalTitleEvent((event) => {
      handler(event.title);
    });
  }

  /** The program rang the bell. */
  onBell(handler: () => void): this {
    return this.onTerminalBellEvent(() => {
      handler();
    });
  }

  /** The program reported its working directory. */
  onCwd(handler: (path: string) => void): this {
    return this.onTerminalCwdEvent((event) => {
      handler(event.path);
    });
  }

  /** The program asked to copy text to the clipboard. */
  onClipboardRequest(handler: (text: string) => void): this {
    return this.onTerminalClipboardEvent((event) => {
      handler(event.text);
    });
  }

  /** The program asked for a desktop notification. */
  onNotification(handler: (notification: TerminalNotification) => void): this {
    return this.onTerminalNotificationEvent((event) => {
      handler(event.notification);
    });
  }

  /** A link in the output was clicked. */
  override onLink(handler: (url: string) => void): this {
    return this.onTerminalLinkEvent((event) => {
      handler(event.url);
    });
  }

  /** The marked prompts changed. */
  onMarksChange(handler: (marks: readonly TerminalMark[]) => void): this {
    return this.onTerminalMarksEvent((event) => {
      handler(event.marks);
    });
  }

  /** The terminal scrolled or resized. */
  onViewportChange(handler: (viewport: TerminalViewport) => void): this {
    return this.onTerminalViewportEvent((event) => {
      handler(event.viewport);
    });
  }

  /** A key was pressed or released; `consume()` keeps it from the program. */
  onKey(handler: (key: TerminalKeySample) => void): this {
    return this.onTerminalKeyEvent((event) => {
      let consumed = false;
      const wasConsumed = () => consumed;
      handler({
        ...event.key,
        consume: () => {
          consumed = true;
        },
      });
      return wasConsumed() ? { type: "consume" } : undefined;
    });
  }
}
