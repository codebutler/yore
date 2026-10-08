import type { CanvasPixels } from "../../renderer/canvas-values-contract.ts";
import type { Rect } from "../../renderer/dom/dom.ts";
import type { WindowHandle } from "../../renderer/dom/window.ts";

export type WaylandPointerPhase = "down" | "move" | "up" | "cancel" | "enter" | "leave";

export interface WaylandPointerSample {
  readonly phase: WaylandPointerPhase;
  readonly pointerId: number;
  readonly button: number;
  readonly clientX: number;
  readonly clientY: number;
}

export interface WaylandKeySample {
  readonly kind: "down" | "up";
  readonly key: string;
  readonly code: string;
  readonly location: number;
  readonly repeat: boolean;
  readonly modifiers: {
    readonly shift: boolean;
    readonly alt: boolean;
    readonly ctrl: boolean;
    readonly meta: boolean;
  };
}

export interface WaylandSurfaceView {
  readonly clientRect: () => Rect;
  readonly backingSize: () => { readonly width: number; readonly height: number };
  readonly setBacking: (width: number, height: number) => void;
  readonly blitPixels: (pixels: CanvasPixels) => void;
  readonly onPointer: (handler: (sample: WaylandPointerSample) => void) => void;
  readonly onKey: (handler: (sample: WaylandKeySample) => void) => void;
  readonly focus: () => void;
  readonly capturePointer: (pointerId: number) => void;
  readonly releasePointer: (pointerId: number) => void;
  readonly setDragBlocked: (blocked: boolean) => void;
  readonly dispose: () => void;
}

export interface WaylandMountedWindow {
  readonly window: WindowHandle;
  readonly surface: WaylandSurfaceView;
}

export interface WaylandWindowHost {
  readonly mountToplevel: (options: {
    readonly instanceKey: string;
    readonly title: string;
    readonly clientDecorated: boolean;
    readonly hideFromTaskbar: boolean;
  }) => Promise<WaylandMountedWindow>;
  readonly maximize: (window: WindowHandle) => void;
  readonly unmaximize: (window: WindowHandle) => void;
  readonly minimize: (window: WindowHandle) => void;
  readonly close: (window: WindowHandle) => void;
  /** Route the window's close request (its × and closeWindow) to `action`
   *  instead of the default teardown; null restores the default. */
  readonly setCloseAction: (window: WindowHandle, action: (() => void) | null) => void;
  readonly setBodySize: (window: WindowHandle, width: number, height: number) => boolean;
  readonly setTaskButtonHidden: (window: WindowHandle, hidden: boolean) => void;
  readonly frameState: (window: WindowHandle) => {
    readonly active: boolean;
    readonly maximized: boolean;
  };
  readonly isResizing: (window: WindowHandle) => boolean;
  readonly workingArea: () => {
    readonly width: number;
    readonly height: number;
  };
}
