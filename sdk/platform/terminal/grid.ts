import type { TerminalKeyModes } from "./key-encoder.ts";
import type {
  TerminalKey,
  TerminalMark,
  TerminalNotification,
  TerminalSearchResult,
  TerminalSurfaceState,
} from "../renderer/terminal-surface-contract.ts";

/** Values owned by the VT session. No engine objects or renderer handles. */
export interface TerminalCell {
  readonly text: string;
  readonly width: number;
  readonly foreground: number;
  readonly background: number;
  readonly foregroundDefault: boolean;
  readonly backgroundDefault: boolean;
  /** bold, italic, underline, strike, inverse, invisible, blink, faint. */
  readonly flags: number;
  readonly link: string | null;
  readonly image?: boolean;
}
export interface TerminalPoint {
  readonly row: number;
  readonly column: number;
}
export interface TerminalSelection {
  readonly anchor: TerminalPoint;
  readonly focus: TerminalPoint;
  readonly text: string;
}
export interface TerminalImage {
  readonly id: number;
  readonly generation: bigint;
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
}
export interface TerminalImagePlacement {
  readonly image: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly sourceX: number;
  readonly sourceY: number;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly z: number;
}
export interface TerminalGrid {
  readonly keyModes: TerminalKeyModes;
  readonly cols: number;
  readonly rows: number;
  readonly lines: readonly (readonly TerminalCell[])[];
  readonly top: number;
  readonly scrollback: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly foreground: number;
  readonly background: number;
  readonly cursorColor: number;
  readonly selectionBackground: number;
  readonly cursor: {
    readonly column: number;
    readonly row: number;
    readonly visible: boolean;
    readonly blinking: boolean;
    readonly style: "block" | "bar" | "underline";
  };
  readonly selection: TerminalSelection | null;
  readonly marks: readonly TerminalMark[];
  readonly alternate: boolean;
  readonly images: readonly TerminalImage[];
  readonly placements: readonly TerminalImagePlacement[];
}
export interface TerminalColors {
  readonly foreground: number;
  readonly background: number;
  readonly cursor: number;
  readonly palette: readonly number[];
}
export type TerminalInput =
  | {
      readonly type: "init";
      readonly options: TerminalSurfaceState;
      readonly cols: number;
      readonly rows: number;
      readonly cellWidth: number;
      readonly cellHeight: number;
      readonly colors: TerminalColors;
    }
  | { readonly type: "write"; readonly bytes: Uint8Array }
  | {
      readonly type: "resize";
      readonly cols: number;
      readonly rows: number;
      readonly cellWidth: number;
      readonly cellHeight: number;
    }
  | { readonly type: "colors"; readonly colors: TerminalColors }
  | { readonly type: "key"; readonly key: TerminalKey }
  | { readonly type: "text"; readonly text: string; readonly paste: boolean }
  | { readonly type: "focus"; readonly focused: boolean }
  | { readonly type: "scroll"; readonly line: number }
  | { readonly type: "select"; readonly anchor: TerminalPoint; readonly focus: TerminalPoint }
  | { readonly type: "clear-selection" }
  | { readonly type: "select-unit"; readonly point: TerminalPoint; readonly unit: "word" | "line" }
  | { readonly type: "search"; readonly query: string; readonly direction: -1 | 0 | 1 }
  | {
      readonly type: "pointer";
      readonly kind: "down" | "up" | "move" | "wheel" | "cancel";
      readonly time?: number;
      readonly column: number;
      /** Viewport-relative; may lie outside the grid during a captured selection drag. */
      readonly row: number;
      readonly button: number;
      readonly shift: boolean;
      readonly alt: boolean;
      readonly ctrl: boolean;
    };
export type TerminalOutput =
  | { readonly type: "processed"; readonly serial: number }
  | {
      readonly type: "grid";
      readonly serial: number;
      readonly grid: Omit<TerminalGrid, "lines" | "images"> & {
        readonly imageIds: readonly number[];
      };
      readonly images: readonly TerminalImage[];
      readonly lines: readonly { readonly row: number; readonly cells: readonly TerminalCell[] }[];
    }
  | { readonly type: "data"; readonly bytes: Uint8Array }
  | { readonly type: "title"; readonly title: string }
  | { readonly type: "cwd"; readonly path: string }
  | { readonly type: "clipboard"; readonly text: string }
  | { readonly type: "notification"; readonly notification: TerminalNotification }
  | { readonly type: "bell" }
  | { readonly type: "search"; readonly result: TerminalSearchResult }
  | { readonly type: "error"; readonly message: string };
