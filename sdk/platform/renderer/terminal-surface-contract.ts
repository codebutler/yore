// Closed renderer contract for a byte-duplex terminal surface.

/** A console always draws in the system monospace face (MONO_FONT_STACK). */
export interface TerminalConsoleState {
  /** A console's text size, in pixels. */
  readonly fontSize: number;
  /** A console's cursor blinks. */
  readonly cursorBlink: boolean;
  /** A console turns each line feed into a new line (a carriage return too). */
  readonly convertEol: boolean;
  /** How many lines a console keeps above the screen. */
  readonly scrollback: number;
}

export interface InteractiveTerminalState {
  /** Shell integration, scrollback search, and desktop protocol events. */
  readonly mode: "interactive";
  /** Defaults to true; the designer holds the cursor steady. */
  readonly cursorBlink?: boolean;
}

/** How a terminal draws: a console (`fontSize`, `cursorBlink`, `convertEol`,
 *  `scrollback`) or an interactive terminal (`mode`). */
export type TerminalSurfaceOptions = TerminalConsoleState | InteractiveTerminalState;
export type TerminalSurfaceState = TerminalSurfaceOptions;

/** A terminal's size in character cells. */
export interface TerminalSurfaceSize {
  /** The number of columns. */
  readonly cols: number;
  /** The number of rows. */
  readonly rows: number;
}

/** A ready terminal's geometry and supported image transport. These describe
 * the byte protocol a program can use, not the engine that implements it. */
export interface TerminalSurfaceReady extends TerminalSurfaceSize {
  /** Direct Kitty graphics transfers, or text-only output. */
  readonly imageProtocol: "kitty" | "none";
}

/** A shell prompt the terminal marked (OSC 133): where a command started and how it ended. */
export interface TerminalMark {
  /** The buffer line the prompt is on. */
  readonly line: number;
  /** The command's exit status, once it has finished. */
  readonly exit?: number;
  /** The command is still running. */
  readonly running?: boolean;
}

/** Which buffer lines show. */
export interface TerminalViewport {
  /** The first buffer line on screen. */
  readonly top: number;
  /** The number of rows on screen. */
  readonly rows: number;
  /** The height of one row, in pixels. */
  readonly cellHeight: number;
}

/** A desktop notification the program in the terminal asked for (OSC 9 / 777). */
export interface TerminalNotification {
  /** The notification's title. */
  readonly title?: string;
  /** The notification's text. */
  readonly body?: string;
}

/** A terminal key transition projected to plain values at the platform edge. */
export interface TerminalKey {
  /** "down" when the key is pressed, "up" when it is released. */
  readonly kind: "down" | "up";
  /** The key's value ("a", "Enter", "ArrowUp"…). */
  readonly key: string;
  /** The physical key ("KeyA", "Enter"…). */
  readonly code: string;
  /** The key's legacy numeric code (0 when the platform has none). */
  readonly keyCode: number;
  /** Where the key is on the keyboard: 0 standard, 1 left, 2 right, 3 numeric keypad. */
  readonly location: number;
  /** The key is repeating because it is held down. */
  readonly repeat: boolean;
  /** Shift is held. */
  readonly shift: boolean;
  /** Alt (Option) is held. */
  readonly alt: boolean;
  /** Control is held. */
  readonly ctrl: boolean;
  /** Command (or the Windows key) is held. */
  readonly meta: boolean;
  /** Focus is in a text field. */
  readonly inText: boolean;
  /** The key is part of an input-method composition. */
  readonly composing: boolean;
}

/** Where a terminal's scrollback search stands. */
export interface TerminalSearchResult {
  /** The text searched for. */
  readonly query: string;
  /** The current match, counting from 1 (0 when there is none). */
  readonly current: number;
  /** How many matches the scrollback holds. */
  readonly total: number;
  /** Whether the search is still running. */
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
