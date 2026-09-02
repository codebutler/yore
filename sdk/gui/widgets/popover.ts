// Retained anchored popover widget (#950).

import { viewport } from "../../platform/dom.ts";
import { mountRetainedToDocumentBody } from "../../platform/retained-portal.ts";
import {
  Z_BANDS,
  computePlacement,
  type Bounds,
  type Placement,
  type ZBand,
} from "../floating-layer.ts";
import { prefersReducedMotion } from "../motion-preference.ts";
import { RWidget } from "./widget.ts";

interface KeyboardModule {
  pushHandler(
    name: string,
    handler: (event: { readonly key: string }) => boolean | void,
  ): () => void;
}

let keyboardPromise: Promise<KeyboardModule> | null = null;
function loadKeyboard(): Promise<KeyboardModule> {
  return (keyboardPromise ??= import("../../../js/keyboard.ts") as Promise<KeyboardModule>);
}

export interface PopoverOptions {
  readonly anchor: Bounds;
  readonly content: RWidget;
  readonly placement?: Placement;
  readonly matchWidth?: boolean;
  readonly band?: ZBand;
  readonly onDismiss?: () => void;
}

export interface PopoverHandle {
  close(): void;
}

export class RPopover extends RWidget {
  readonly #options: PopoverOptions;
  #closed = false;
  #unmountOverlay: (() => void) | null = null;

  constructor(options: PopoverOptions) {
    super("popover");
    this.#options = options;
    this.fixed()
      .z(Z_BANDS[options.band ?? "modal"])
      .opacity(0)
      .noPointer()
      .transformOrigin("left", options.placement === "top-start" ? "bottom" : "top")
      .child(options.content)
      .interactions({ outsidePress: true })
      .onOutsidePress(() => this.close());
  }

  /** Mount and reveal this standalone popover through the renderer boundary. */
  openOverlay(): this {
    if (this.lifecycle !== "detached" || this.parent) {
      throw new Error("only a detached root popover can open as an overlay");
    }
    this.#unmountOverlay = mountRetainedToDocumentBody(this);
    this.#wireEscape();
    this.#place();
    return this;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    const finalize = () => {
      const unmount = this.#unmountOverlay;
      this.#unmountOverlay = null;
      if (unmount) unmount();
      else this.dispose();
    };
    if (prefersReducedMotion()) finalize();
    else {
      this.motion(["opacity", "transform"], 100, "ease").opacity(0).scale(0.94);
      setTimeout(finalize, 100);
    }
    this.#options.onDismiss?.();
  }

  #place(): void {
    const { anchor } = this.#options;
    if (this.#options.matchWidth) this.minW(anchor.right - anchor.left);
    this.flush();
    const size = this.measure();
    const placed = computePlacement(
      anchor,
      size.width,
      size.height,
      this.#options.placement ?? "bottom-start",
      viewport(),
    );
    this.left(placed.left).top(placed.top).pointerEvents("auto");
    if (prefersReducedMotion()) {
      this.scale(1).opacity(1);
      return;
    }
    this.motion(["opacity", "transform"], 100, "ease").scale(0.94).flush();
    this.measure();
    this.scale(1).opacity(1);
  }

  #wireEscape(): void {
    let unregister: (() => void) | null = null;
    let cancelled = false;
    void loadKeyboard().then((keyboard) => {
      if (cancelled || this.#closed) return;
      unregister = keyboard.pushHandler("popover", (event) => {
        if (event.key !== "Escape") return;
        this.close();
        return true;
      });
    });
    this.own(() => {
      cancelled = true;
      unregister?.();
    });
  }
}

export function openPopover(options: PopoverOptions): PopoverHandle {
  const popover = new RPopover(options).openOverlay();
  return { close: () => popover.close() };
}
