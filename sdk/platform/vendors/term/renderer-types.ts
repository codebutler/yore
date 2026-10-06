// sdk/platform/vendors/term/renderer-types.ts — the shared byte-duplex
// terminal renderer contract both vendor wrappers (../xterm-terminal.ts and
// ../ghostty-terminal.ts) implement, and apps/terminal/terminal-window.ts
// consumes to drive whichever renderer a tab picked. Hoisted out of
// apps/terminal/ so the platform wrappers never import upward into js/**
// (#627 — layering is about dependency direction; the app importing DOWN
// from here is fine).
//
// DOM-FREE: `open()` takes a platform `Host` and `onKey()` delivers `KeySample`s (never a raw
// `KeyboardEvent`) — the two members that used to name DOM types directly.
// The actual element construction, CSS adoption, and mouse/keyboard DOM
// wiring live entirely inside the two vendor wrappers; this file only
// types the contract between them and the DOM-free driver.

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
