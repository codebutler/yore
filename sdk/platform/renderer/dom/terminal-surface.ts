// Renderer-private xterm.js/Ghostty capability for the TerminalSurface widget.

import { isInteractiveTerminal } from "../../terminal/options.ts";
import { readLocalStorage } from "../../storage.ts";
import { createRawXtermTerminal, createXtermRenderer } from "../../vendors/xterm-terminal.ts";
import { MONO_FONT_STACK, TERMINAL_FONT_SIZE } from "../../font-assets.ts";
import type { KeySample } from "./dom.ts";
import type { TerminalRenderer } from "../../vendors/term/renderer-types.ts";
import type {
  TerminalConsoleState,
  TerminalKey,
  TerminalMark,
  TerminalNotification,
  TerminalSearchResult,
  TerminalSurfaceAction,
  TerminalSurfaceSize,
  TerminalSurfaceReady,
  TerminalSurfaceState,
  TerminalViewport,
} from "../terminal-surface-contract.ts";

export interface TerminalSurfaceEvents {
  readonly onSearch: (result: TerminalSearchResult) => void;
  readonly onData: (bytes: Uint8Array) => void;
  readonly onResize: (size: TerminalSurfaceSize) => void;
  readonly onReady: (state: TerminalSurfaceReady) => void;
  readonly onError: (message: string) => void;
  readonly onTitle: (title: string) => void;
  readonly onBell: () => void;
  readonly onCwd: (path: string) => void;
  readonly onClipboard: (text: string) => void;
  readonly onNotification: (notification: TerminalNotification) => void;
  readonly onLink: (url: string) => void;
  readonly onMarks: (marks: readonly TerminalMark[]) => void;
  readonly onViewport: (viewport: TerminalViewport) => void;
  /** true passes the key to the terminal; false swallows it. */
  readonly onKey: (key: TerminalKey) => boolean;
}

type RawTerminal = ReturnType<typeof createRawXtermTerminal>;
type QueuedAction = Extract<
  TerminalSurfaceAction,
  { type: "write" | "focus" | "scroll-to-line" | "search" }
>;

function projectKey(key: KeySample): TerminalKey {
  return {
    kind: key.kind,
    key: key.key,
    code: key.code,
    keyCode: key.keyCode,
    location: key.location,
    repeat: key.repeat,
    shift: key.shift,
    alt: key.alt,
    ctrl: key.ctrl,
    meta: key.meta,
    inText: key.inText,
    composing: key.composing,
  };
}

/** xterm.js and Ghostty measure their cell from the face when they open, and
 * keep that grid: a terminal opened on a fallback face stays mis-sized after
 * the real one arrives. So every terminal opens after the monospace face has
 * loaded (or failed to — then the fallback is what it will draw with). */
function monoFaceReady(): Promise<unknown> {
  return document.fonts
    .load(`${TERMINAL_FONT_SIZE}px ${MONO_FONT_STACK}`, "M")
    .catch(() => undefined);
}

export class TerminalSurface {
  readonly #resizeObserver: ResizeObserver;
  #host: HTMLElement;
  #events: TerminalSurfaceEvents;
  #raw: RawTerminal | null = null;
  #terminal: TerminalRenderer | null = null;
  #queued: QueuedAction[] = [];
  #size: TerminalSurfaceSize = { cols: 0, rows: 0 };
  #disposers: (() => void)[] = [];
  #imageProtocol: TerminalSurfaceReady["imageProtocol"] = "none";
  #disposed = false;
  #failed = false;
  #bindingGeneration = 0;

  constructor(host: HTMLElement, state: TerminalSurfaceState, events: TerminalSurfaceEvents) {
    this.#host = host;
    this.#events = events;
    this.#resizeObserver = new ResizeObserver(() => this.#fitCurrent());

    const faceReady = monoFaceReady();
    if (!isInteractiveTerminal(state)) {
      void faceReady.then(() => this.#openConsole(state));
      return;
    }
    // A private adapter preference, never a widget/app option. Existing
    // surfaces retain their backend when this setting changes.
    if (readLocalStorage("yore.terminal.backend") !== "xterm") {
      this.#imageProtocol = "kitty";
      void Promise.all([import("../../vendors/ghostty-terminal.ts"), faceReady])
        .then(([{ createGhosttyRenderer }]) => createGhosttyRenderer(state.cursorBlink !== false))
        .then((terminal) => this.#openInteractive(terminal))
        .catch((error) => this.#fail(error));
      return;
    }
    void faceReady.then(() => {
      if (this.#disposed) return;
      try {
        this.#openInteractive(createXtermRenderer(state.cursorBlink !== false));
      } catch (error) {
        this.#fail(error);
      }
    });
  }

  #openConsole(state: TerminalConsoleState): void {
    if (this.#disposed) return;
    const terminal = createRawXtermTerminal(state);
    this.#raw = terminal;
    terminal.onData((text) =>
      this.#available(() => this.#events.onData(new TextEncoder().encode(text))),
    );
    terminal.onResize((cols, rows) => {
      this.#size = { cols, rows };
      this.#available(() => this.#events.onResize(this.#size));
    });
    try {
      terminal.open(this.#host);
      this.#resizeObserver.observe(this.#host);
      this.#size = { cols: terminal.cols, rows: terminal.rows };
      const queued = this.#queued;
      this.#queued = [];
      for (const action of queued) {
        if (action.type === "write") terminal.write(action.bytes);
        else if (action.type === "focus") terminal.focus();
      }
      this.#emitReady();
    } catch (error) {
      terminal.dispose();
      this.#raw = null;
      this.#fail(error);
    }
  }

  #openInteractive(terminal: TerminalRenderer): void {
    if (this.#disposed) {
      terminal.dispose();
      return;
    }
    this.#terminal = terminal;
    this.#disposers = [
      terminal.onSearchChange((result) => this.#available(() => this.#events.onSearch(result))),
      terminal.onData((bytes) => this.#available(() => this.#events.onData(bytes))),
      terminal.onResize((cols, rows) => {
        this.#size = { cols, rows };
        this.#available(() => this.#events.onResize(this.#size));
      }),
      terminal.onTitle((title) => this.#available(() => this.#events.onTitle(title))),
      terminal.onBell(() => this.#available(() => this.#events.onBell())),
      terminal.onCwd((path) => this.#available(() => this.#events.onCwd(path))),
      terminal.onClipboard((text) => this.#available(() => this.#events.onClipboard(text))),
      terminal.onNotify((notification) =>
        this.#available(() => this.#events.onNotification(notification)),
      ),
      terminal.onLink((url) => this.#available(() => this.#events.onLink(url))),
      terminal.onMarksChanged(() => this.#available(() => this.#events.onMarks(terminal.marks()))),
      terminal.onViewportChange(() =>
        this.#available(() => this.#events.onViewport(terminal.viewport())),
      ),
    ];
    terminal.onKey((key) =>
      this.#disposed || this.#failed ? true : this.#events.onKey(projectKey(key)),
    );
    try {
      terminal.open(this.#host);
      this.#resizeObserver.observe(this.#host);
      this.#fitCurrent();
      const queued = this.#queued;
      this.#queued = [];
      for (const action of queued) this.#runInteractive(action);
      this.#emitReady();
    } catch (error) {
      this.#fail(error);
    }
  }

  #available(callback: () => void): void {
    if (!this.#disposed && !this.#failed) callback();
  }

  #emitReady(): void {
    const generation = this.#bindingGeneration;
    queueMicrotask(() => {
      if (!this.#disposed && !this.#failed && generation === this.#bindingGeneration) {
        this.#events.onReady({ ...this.#size, imageProtocol: this.#imageProtocol });
      }
    });
  }

  #fail(error: unknown): void {
    if (this.#disposed || this.#failed) return;
    this.#failed = true;
    this.#resizeObserver.disconnect();
    this.#disposeTerminal();
    const message = error instanceof Error ? error.message : String(error);
    queueMicrotask(() => {
      if (!this.#disposed) this.#events.onError(message);
    });
  }

  #fitCurrent(): void {
    if (this.#disposed || this.#failed) return;
    if (this.#raw) {
      this.#raw.fit();
      this.#size = { cols: this.#raw.cols, rows: this.#raw.rows };
    } else if (this.#terminal) {
      this.#terminal.fit();
      this.#size = { cols: this.#terminal.cols(), rows: this.#terminal.rows() };
    }
  }

  rebind(host: HTMLElement, events: TerminalSurfaceEvents): void {
    if (this.#disposed || this.#failed) throw new Error("terminal surface is unavailable");
    this.#bindingGeneration += 1;
    this.#events = events;
    this.#resizeObserver.unobserve(this.#host);
    if (this.#raw) this.#raw.rehost(host);
    else this.#terminal?.rehost(host);
    this.#host = host;
    if (this.#raw || this.#terminal) {
      this.#resizeObserver.observe(host);
      this.#fitCurrent();
      this.#emitReady();
    }
  }

  #runInteractive(action: QueuedAction): void {
    const terminal = this.#terminal;
    if (!terminal) return;
    if (action.type === "write") terminal.write(action.bytes);
    else if (action.type === "focus") terminal.focus();
    else if (action.type === "search") terminal.search(action.query, action.direction);
    else terminal.scrollToAbsLine(action.line);
  }

  command(
    action: TerminalSurfaceAction,
  ): TerminalSurfaceSize | readonly TerminalMark[] | TerminalViewport | undefined {
    if (this.#disposed || this.#failed) return;
    if (action.type === "fit") {
      this.#fitCurrent();
      return this.#size;
    }
    if (action.type === "read-marks") return this.#terminal?.marks() ?? [];
    if (action.type === "read-viewport") {
      return this.#terminal?.viewport() ?? { top: 0, rows: this.#size.rows, cellHeight: 0 };
    }
    if (this.#terminal) {
      this.#runInteractive(action);
      return;
    }
    if (!this.#raw) {
      this.#queued.push(
        action.type === "write" ? { ...action, bytes: action.bytes.slice() } : action,
      );
      return;
    }
    if (action.type === "write") this.#raw.write(action.bytes);
    else if (action.type === "focus") this.#raw.focus();
    return;
  }

  #disposeTerminal(): void {
    for (const dispose of this.#disposers.splice(0)) dispose();
    if (this.#raw) {
      this.#raw.dispose();
      this.#raw = null;
    }
    if (this.#terminal) {
      this.#terminal.dispose();
      this.#terminal = null;
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#resizeObserver.disconnect();
    this.#queued = [];
    this.#disposeTerminal();
  }
}
