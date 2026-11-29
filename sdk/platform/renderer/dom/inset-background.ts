import type { PaintState } from "../types.ts";
import { cssColor } from "./css-color.ts";
import {
  borderRadius,
  linearGradient,
  radialGradient,
  repeatingLinearGradient,
} from "./paint-css.ts";

/** An independently bounded fill (`paint.backgroundInset`): a peer behind the
 *  node's content but inside its opacity and clip. The renderer resolves the
 *  node's paint in its current states (hover, selection, …) as Skia does and
 *  hands it here; the node itself then carries no fill. */
export class InsetBackground {
  #peer: HTMLDivElement;
  constructor(private readonly element: HTMLElement) {
    this.#peer = document.createElement("div");
    this.#peer.setAttribute("aria-hidden", "true");
    Object.assign(this.#peer.style, { position: "absolute", pointerEvents: "none", zIndex: "-1" });
  }

  /** Draw the resolved paint's fill inset by its `backgroundInset`. */
  update(paint: PaintState): void {
    const inset = paint.backgroundInset;
    const image = paint.radialGradient
      ? radialGradient(paint.radialGradient)
      : paint.repeatingLinearGradient
        ? repeatingLinearGradient(paint.repeatingLinearGradient)
        : linearGradient(paint.linearGradient);
    const wash = paint.overlay && cssColor(paint.overlay);
    if (!inset || (!paint.background && !image && !wash)) {
      this.#peer.remove();
      return;
    }
    Object.assign(this.#peer.style, {
      inset: `${String(inset.top)}px ${String(inset.right)}px ${String(inset.bottom)}px ${String(inset.left)}px`,
      backgroundColor: paint.background ? cssColor(paint.background) : "transparent",
      backgroundImage:
        [wash && `linear-gradient(${wash}, ${wash})`, image].filter(Boolean).join(", ") || "none",
      borderRadius: borderRadius(paint.radius) ?? "0px",
    });
    // The peer paints under the content of this node only.
    this.element.style.isolation = "isolate";
    if (this.element.firstChild !== this.#peer) this.element.prepend(this.#peer);
  }

  dispose(): void {
    this.element.style.removeProperty("isolation");
    this.#peer.remove();
  }
}
