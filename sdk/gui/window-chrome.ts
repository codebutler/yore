// Renderer-neutral host contract shared by legacy and retained application
// windows. The mount root is deliberately opaque; only the legacy toolkit's
// Window implementation knows how to attach to its compatibility root.

import type { ReadSignal } from "./reactive.ts";
import type { RetainedNode } from "./retained.ts";

export interface KeyInfo {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  /** True when a text-entry control has focus. */
  readonly inText: boolean;
  /** True when the focused retained control owns unmodified key presses. */
  readonly inLocalControl?: boolean;
}

export interface WindowFrameRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Typed frame mechanics for views that intentionally move or resize their
 * owning application window. Native frame nodes stay below WindowChrome. */
export interface WindowFrameController {
  rect(): WindowFrameRect;
  moveTo(left: number, top: number, durationMs?: number): Promise<void>;
  setHeight(height: number): void;
}

export interface WindowChrome {
  readonly root: unknown;
  /** Mount one semantic retained application root into this chrome. */
  mountRetained(root: RetainedNode): () => void;
  setTitle(title: string): void;
  onKey(handler: (event: KeyInfo) => boolean | void): void;
  activate(): void;
  readonly visible: ReadSignal<boolean>;
  /** Absent only in recording/headless view fixtures. */
  readonly frame?: WindowFrameController;
  /** Opaque host window token for sheet policy. */
  readonly host?: unknown;
}
