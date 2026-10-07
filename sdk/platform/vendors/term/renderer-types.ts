// Private DOM adapter interface. No app or toolkit contract names a vendor,
// native host or vendor parser; this shape is consumed only by the DOM surface.

import type { KeySample } from "../../renderer/dom/dom.ts";

import type { TerminalSearchResult } from "../../renderer/terminal-surface-contract.ts";

export interface PromptMark {
  line: number;
  exit?: number;
  running?: boolean;
}

export interface TerminalRenderer {
  write(bytes: Uint8Array): void;
  onData(cb: (b: Uint8Array) => void): () => void;
  onResize(cb: (cols: number, rows: number) => void): () => void;
  open(host: HTMLElement): void;
  rehost(host: HTMLElement): void;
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
  onKey(cb: (k: KeySample) => boolean): void;
  marks(): PromptMark[];
  onMarksChanged(cb: () => void): () => void;
  viewport(): { top: number; rows: number; cellHeight: number };
  onViewportChange(cb: () => void): () => void;
  scrollToAbsLine(line: number): void;
  search(query: string, direction: -1 | 0 | 1): void;
  onSearchChange(cb: (result: TerminalSearchResult) => void): () => void;
  dispose(): void;
}
