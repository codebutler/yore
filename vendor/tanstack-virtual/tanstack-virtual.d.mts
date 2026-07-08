// Minimal, self-contained type sibling for tanstack-virtual.mjs — declares only
// the headless surface the toolkit's virtualList uses, so it needs no installed
// node_modules to typecheck (unlike a re-export from @tanstack/virtual-core).
export interface VirtualItem {
  readonly index: number;
  readonly start: number;
  readonly size: number;
  readonly end: number;
  readonly key: number | string;
  readonly lane: number;
}
export interface VirtualizerOptions {
  count: number;
  getScrollElement: () => Element | null;
  estimateSize: (index: number) => number;
  scrollToFn: unknown;
  observeElementRect: unknown;
  observeElementOffset: unknown;
  overscan?: number;
  onChange?: (instance: Virtualizer) => void;
}
export class Virtualizer {
  constructor(options: VirtualizerOptions);
  getTotalSize(): number;
  getVirtualItems(): VirtualItem[];
  scrollToIndex(index: number, options?: { align?: "start" | "center" | "end" | "auto" }): void;
  _didMount(): () => void;
  _willUpdate(): void;
}
export const elementScroll: unknown;
export const observeElementRect: unknown;
export const observeElementOffset: unknown;
