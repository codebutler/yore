// js/apps/terminal/renderer-types.ts — the shared byte-duplex terminal
// renderer contract both renderer-ghostty.ts and renderer-xterm.ts implement,
// and terminal-window.ts consumes to drive whichever renderer a tab picked.
// DOM-typed (HTMLElement/KeyboardEvent) — only ever reached from driver files
// (terminal-window.ts + the two renderer drivers themselves), so it's never
// independently compiled under the no-DOM gate's tsconfig.nodom.json.

export interface PromptMark {
  line: number;
  exit?: number;
  running?: boolean;
}

export interface TerminalRenderer {
  write(bytes: Uint8Array): void;
  onData(cb: (b: Uint8Array) => void): () => void;
  onResize(cb: (cols: number, rows: number) => void): () => void;
  open(el: HTMLElement): void;
  fit(): void;
  cols(): number;
  rows(): number;
  focus(): void;
  onTitle(cb: (title: string) => void): () => void;
  onBell(cb: () => void): () => void;
  onCwd(cb: (path: string) => void): () => void;
  onClipboard(cb: (text: string) => void): () => void;
  onNotify(cb: (n: { title?: string; body?: string }) => void): () => void;
  onLink(cb: (url: string) => void): () => void;
  onKey(cb: (e: KeyboardEvent) => boolean): void;
  marks(): PromptMark[];
  onMarksChanged(cb: () => void): () => void;
  viewport(): { top: number; rows: number; cellHeight: number };
  onViewportChange(cb: () => void): () => void;
  scrollToAbsLine(line: number): void;
  dispose(): void;
}
