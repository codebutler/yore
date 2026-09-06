// Renderer-owned window animation operations.
//
// Window policy chooses the operation, target, members, and fallback. The
// renderer owns capture, native animation, and compositor handoff. No native
// node, canvas, stylesheet, or browser event crosses this contract.

import type { WindowHandle } from "../window.ts";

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
  readonly animationDuration: (baseMs: number) => number;
}

export interface WindowEffectRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export type WindowEffectDirection = "minimize" | "restore";

export interface WindowEffectsHost {
  readonly hostsEnabled: () => boolean;
  readonly minimizeTarget: (window: WindowHandle) => WindowEffectRect | null;
  readonly clearMinimizeTarget: (window: WindowHandle) => void;
  readonly flip: (
    windows: readonly WindowHandle[],
    target: WindowEffectRect,
    direction: WindowEffectDirection,
    onComplete: () => void,
  ) => void;
  readonly genieMinimize: (
    lead: WindowHandle,
    target: WindowEffectRect,
    members: readonly WindowHandle[],
    onComplete: () => void,
  ) => Promise<boolean>;
  readonly genieRestore: (
    lead: WindowHandle,
    target: WindowEffectRect,
    members: readonly WindowHandle[],
    onComplete: () => void,
  ) => Promise<boolean>;
  readonly burn: (members: readonly WindowHandle[]) => void;
  readonly morphResize: (window: WindowHandle, apply: () => void) => Promise<void>;
  readonly compositor?: WindowEffectsCompositor;
}
