// Temporary internal bridge while legacy Window chrome migrates to #950.
// The retained subtree remains semantic; only this toolkit-owned adapter sees
// the legacy Box target, and the private renderer owns every descendant node.

import { DomRetainedRenderer } from "../platform/renderer/dom-renderer.ts";
import type { RetainedNode } from "./retained.ts";
import { Box } from "./toolkit.ts";

export class RetainedHost extends Box {
  readonly #disposeRetained: () => void;

  constructor(root: RetainedNode) {
    super();
    const mounted = root.mount(new DomRetainedRenderer(), this.node);
    this.#disposeRetained = () => mounted.dispose();
  }

  override dispose(): void {
    this.#disposeRetained();
    super.dispose();
  }
}
