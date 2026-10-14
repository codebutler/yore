import type {
  TerminalKey,
  TerminalMark,
  TerminalNotification,
  TerminalSearchResult,
  TerminalSurfaceSize,
  TerminalSurfaceReady,
  TerminalViewport,
} from "../renderer/terminal-surface-contract.ts";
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
