// Semantic byte-duplex terminal. The renderer privately owns xterm.js or
// Ghostty and exposes only ordinary terminal values and actions.

import type {
  RenderResult,
  TerminalKey,
  TerminalMark,
  TerminalNotification,
  TerminalSearchResult,
  TerminalSurfaceAction,
  TerminalSurfaceSize,
  TerminalSurfaceState,
  TerminalViewport,
} from "../../../platform/renderer/types.ts";
import { Widget } from "./widget.ts";

export type TerminalSurfaceOptions = TerminalSurfaceState;
export type {
  TerminalKey,
  TerminalMark,
  TerminalNotification,
  TerminalSurfaceSize,
  TerminalViewport,
};

export class TerminalSurface extends Widget {
  constructor(options: TerminalSurfaceOptions) {
    super("terminal-surface");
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

  write(bytes: Uint8Array): this {
    this.#command({ type: "write", bytes });
    return this;
  }

  fit(): TerminalSurfaceSize {
    const response = this.#command({ type: "fit" });
    if (response?.type !== "terminal-size")
      throw new Error("renderer did not return terminal geometry");
    return response.size;
  }

  focusTerminal(): this {
    this.#command({ type: "focus" });
    return this;
  }

  marks(): readonly TerminalMark[] {
    const response = this.#command({ type: "read-marks" });
    if (response?.type !== "terminal-marks")
      throw new Error("renderer did not return terminal marks");
    return response.marks;
  }

  viewport(): TerminalViewport {
    const response = this.#command({ type: "read-viewport" });
    if (response?.type !== "terminal-viewport") {
      throw new Error("renderer did not return a terminal viewport");
    }
    return response.viewport;
  }

  scrollToLine(line: number): this {
    this.#command({ type: "scroll-to-line", line });
    return this;
  }

  search(query: string, direction: -1 | 0 | 1 = 0): this {
    this.#command({ type: "search", query, direction });
    return this;
  }

  onSearchChange(handler: (result: TerminalSearchResult) => void): this {
    return this.onTerminalSearchEvent((event) => handler(event.result));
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

  onTitle(handler: (title: string) => void): this {
    return this.onTerminalTitleEvent((event) => handler(event.title));
  }

  onBell(handler: () => void): this {
    return this.onTerminalBellEvent(() => handler());
  }

  onCwd(handler: (path: string) => void): this {
    return this.onTerminalCwdEvent((event) => handler(event.path));
  }

  onClipboardRequest(handler: (text: string) => void): this {
    return this.onTerminalClipboardEvent((event) => handler(event.text));
  }

  onNotification(handler: (notification: TerminalNotification) => void): this {
    return this.onTerminalNotificationEvent((event) => handler(event.notification));
  }

  override onLink(handler: (url: string) => void): this {
    return this.onTerminalLinkEvent((event) => handler(event.url));
  }

  onMarksChange(handler: (marks: readonly TerminalMark[]) => void): this {
    return this.onTerminalMarksEvent((event) => handler(event.marks));
  }

  onViewportChange(handler: (viewport: TerminalViewport) => void): this {
    return this.onTerminalViewportEvent((event) => handler(event.viewport));
  }

  onKey(handler: (key: TerminalKey) => boolean | void): this {
    return this.onTerminalKeyEvent((event) =>
      handler(event.key) === false ? { type: "consume" } : undefined,
    );
  }
}
