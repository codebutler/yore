import type { WindowHandle } from "./window.ts";

export interface WindowEffectsCompositor {
  readonly hostsEnabled: () => boolean;
  readonly screenHost: () => HTMLCanvasElement | null;
  readonly windowHost: (window: WindowHandle) => HTMLCanvasElement | null;
  readonly skip: (
    window: WindowHandle,
    skipped: boolean,
    options?: { readonly hide?: boolean; readonly interactive?: boolean },
  ) => void;
  readonly shadow: (window: WindowHandle) => {
    readonly dx: number;
    readonly dy: number;
    readonly rgba: readonly [number, number, number, number];
  } | null;
  /**
   * Run `fn` right after each successful paint of the window's host — the one
   * moment its bitmap is guaranteed current. Returns the unsubscribe.
   */
  readonly onHostPainted: (window: WindowHandle, fn: () => void) => () => void;
  readonly animationDuration: (baseMs: number) => number;
}
