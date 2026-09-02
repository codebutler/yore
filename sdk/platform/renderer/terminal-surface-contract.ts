// Closed renderer contract for a retained byte-duplex terminal surface.

export interface TerminalSurfaceState {
  readonly fontFamily: string;
  readonly fontSize: number;
  readonly cursorBlink: boolean;
  readonly convertEol: boolean;
  readonly scrollback: number;
}

export interface TerminalSurfaceSize {
  readonly cols: number;
  readonly rows: number;
}

export type TerminalSurfaceAction =
  | { readonly type: "write"; readonly bytes: Uint8Array }
  | { readonly type: "fit" }
  | { readonly type: "focus" };
