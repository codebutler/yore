// Closed renderer contract for a byte-duplex terminal surface.

/** A console always draws in the system monospace face (MONO_FONT_STACK). */
export interface TerminalConsoleState {
  readonly fontSize: number;
  readonly cursorBlink: boolean;
  readonly convertEol: boolean;
  readonly scrollback: number;
}

export interface InteractiveTerminalState {
  readonly renderer: "xterm" | "ghostty";
}

export type TerminalSurfaceState = TerminalConsoleState | InteractiveTerminalState;

export interface TerminalSurfaceSize {
  readonly cols: number;
  readonly rows: number;
}

export interface TerminalMark {
  readonly line: number;
  readonly exit?: number;
  readonly running?: boolean;
}

export interface TerminalViewport {
  readonly top: number;
  readonly rows: number;
  readonly cellHeight: number;
}

export interface TerminalNotification {
  readonly title?: string;
  readonly body?: string;
}

/** A terminal key transition projected to plain values at the platform edge. */
export interface TerminalKey {
  readonly kind: "down" | "up";
  readonly key: string;
  readonly code: string;
  readonly keyCode: number;
  readonly location: number;
  readonly repeat: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly inText: boolean;
  readonly composing: boolean;
}

export interface TerminalSearchResult {
  readonly query: string;
  readonly current: number;
  readonly total: number;
  readonly searching: boolean;
}

export type TerminalSurfaceAction =
  | { readonly type: "write"; readonly bytes: Uint8Array }
  | { readonly type: "search"; readonly query: string; readonly direction: -1 | 0 | 1 }
  | { readonly type: "fit" }
  | { readonly type: "focus" }
  | { readonly type: "read-marks" }
  | { readonly type: "read-viewport" }
  | { readonly type: "scroll-to-line"; readonly line: number };
