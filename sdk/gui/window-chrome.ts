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
}

export interface WindowChrome {
  readonly root: unknown;
  /** Mount one semantic retained application root into this chrome. */
  mountRetained(root: RetainedNode): () => void;
  setTitle(title: string): void;
  onKey(handler: (event: KeyInfo) => boolean | void): void;
  activate(): void;
  readonly visible: ReadSignal<boolean>;
  /** Opaque host window token for sheet policy. */
  readonly host?: unknown;
}
