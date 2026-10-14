import type { PaintState } from "../types.ts";
import { resolveWidgetStyle } from "../widget-defaults.ts";
import { cssColor } from "./css-color.ts";
import {
  borderRadius,
  linearGradient,
  radialGradient,
  repeatingLinearGradient,
} from "./paint-css.ts";

export const INSET_BACKGROUND_CSS = `
[data-yore-inset-background] { background-color:transparent!important; background-image:none!important; isolation:isolate; position:relative; }
`;

/** An independently bounded fill, behind content but inside the node's
 * opacity/clip. Resolve the same typed states as Skia, so hover and selection
 * do not require copying computed CSS or freezing theme colors. */
export class InsetBackground {
  #paint: PaintState = {};
  #peer: HTMLDivElement;
  #observer: MutationObserver;
  #parent: HTMLElement | null = null;
  readonly #events = [
    "pointerenter",
    "pointerleave",
    "pointerdown",
    "pointerup",
    "focusin",
    "focusout",
    "keydown",
    "keyup",
  ];
  #frame: number | null = null;
  readonly #refresh = () => this.update(this.#paint);
  readonly #stateEvent = () => {
    this.#refresh();
    // :active can clear after pointer/key release dispatch finishes.
    if (this.#frame !== null) cancelAnimationFrame(this.#frame);
    this.#frame = requestAnimationFrame(() => {
      this.#frame = null;
      this.#refresh();
    });
  };
  constructor(private readonly element: HTMLElement) {
    this.#peer = document.createElement("div");
    this.#peer.setAttribute("aria-hidden", "true");
    Object.assign(this.#peer.style, { position: "absolute", pointerEvents: "none", zIndex: "-1" });
    for (const event of this.#events) element.addEventListener(event, this.#stateEvent);
    this.#observer = new MutationObserver(this.#refresh);
    this.#observer.observe(element, {
      attributes: true,
      attributeFilter: [
        "aria-selected",
        "aria-pressed",
        "disabled",
        "aria-disabled",
        "data-yore-first-sibling",
        "data-yore-last-sibling",
      ],
    });
  }
  update(paint: PaintState): void {
    this.#paint = paint;
    const element = this.element;
    if (this.#parent !== element.parentElement) {
      this.#parent?.removeEventListener("pointerenter", this.#refresh);
      this.#parent?.removeEventListener("pointerleave", this.#refresh);
      this.#parent = element.parentElement;
      this.#parent?.addEventListener("pointerenter", this.#refresh);
      this.#parent?.addEventListener("pointerleave", this.#refresh);
    }
    const inset = paint.backgroundInset;
    if (!inset) {
      element.removeAttribute("data-yore-inset-background");
      this.#peer.remove();
      return;
    }
    const selected = element.getAttribute("aria-selected") === "true";
    const pressed = element.getAttribute("aria-pressed") === "true";
    const resolved = resolveWidgetStyle({}, paint, {
      enabled: !element.matches(":disabled,[aria-disabled=true]"),
      hovered: element.matches(":hover"),
      parentHovered: this.#parent?.matches(":hover"),
      pressed: element.matches(":active"),
      selected: selected || pressed,
      semanticSelected: selected,
      semanticPressed: pressed,
      focused: element.matches(":focus"),
      focusVisible: element.matches(":focus-visible"),
      focusWithin: element.matches(":focus-within"),
      firstSibling: element.hasAttribute("data-yore-first-sibling"),
      lastSibling: element.hasAttribute("data-yore-last-sibling"),
    }).paint;
    const background = resolved.background;
    const image = resolved.radialGradient
      ? radialGradient(resolved.radialGradient)
      : resolved.repeatingLinearGradient
        ? repeatingLinearGradient(resolved.repeatingLinearGradient)
        : linearGradient(resolved.linearGradient);
    if (!background && !image) {
      element.removeAttribute("data-yore-inset-background");
      this.#peer.remove();
      return;
    }
    Object.assign(this.#peer.style, {
      inset: `${inset.top}px ${inset.right}px ${inset.bottom}px ${inset.left}px`,
      backgroundColor: background ? cssColor(background) : "transparent",
      backgroundImage: image ?? "none",
      borderRadius: borderRadius(resolved.radius) ?? "0px",
    });
    element.setAttribute("data-yore-inset-background", "");
    if (element.firstChild !== this.#peer) element.prepend(this.#peer);
  }
  dispose(): void {
    if (this.#frame !== null) cancelAnimationFrame(this.#frame);
    this.#observer.disconnect();
    for (const event of this.#events) this.element.removeEventListener(event, this.#stateEvent);
    this.#parent?.removeEventListener("pointerenter", this.#refresh);
    this.#parent?.removeEventListener("pointerleave", this.#refresh);
    this.element.removeAttribute("data-yore-inset-background");
    this.#peer.remove();
  }
}
