// Native realization for standalone Slide content. The original author/player
// remains untouched; all four consumers share S1's object and paint code.
import type {
  SlideObjectViewState,
  SlidePaintLayerState,
  SlidePaintLayerChange,
  SlideState,
} from "./slide-contract.ts";
import { objectElement, slideObjectCss } from "../slide-object-dom.ts";
import { appendPaint, SlidePaint } from "../slide-paint.ts";

const slideObjectSheets = new WeakMap<Document | ShadowRoot, CSSStyleSheet>();

function connectedRoot(host: HTMLElement): Document | ShadowRoot | null {
  const root = host.getRootNode();
  if (root instanceof ShadowRoot) return root;
  if (root instanceof Document && host.isConnected) return root;
  return null;
}

function adoptSlideObjectCss(root: Document | ShadowRoot): void {
  if (slideObjectSheets.has(root)) return;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(slideObjectCss());
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  slideObjectSheets.set(root, sheet);
}

// One sheet per app root. Object hosts mount before they join that root, so
// the shared sheet is installed on the next turn once the renderer places them.
function ensureSlideObjectCss(host: HTMLElement): void {
  const root = connectedRoot(host);
  if (root) {
    adoptSlideObjectCss(root);
    return;
  }
  queueMicrotask(() => {
    const later = host.isConnected ? connectedRoot(host) : null;
    if (later) adoptSlideObjectCss(later);
  });
}

export function renderSlideObject(host: HTMLElement, state: SlideObjectViewState): void {
  ensureSlideObjectCss(host);
  const object = objectElement(state.object, "card", state.mode);
  Object.assign(object.style, { left: "0", top: "0", width: "100%", height: "100%" });
  host.replaceChildren(object);
}

export class DomSlidePaintLayer {
  #host: HTMLDivElement;
  #state: SlidePaintLayerState;
  #paint: SlidePaint;
  #disposed = false;
  #down = (event: PointerEvent): void => {
    if (!this.#state.active || event.button !== 0) return;
    this.#host.setPointerCapture(event.pointerId);
    this.#paint.down(event);
  };
  #move = (event: PointerEvent): void => {
    this.#paint.move(event);
  };
  #up = (event: PointerEvent): void => {
    this.#paint.up();
    if (this.#host.hasPointerCapture(event.pointerId))
      this.#host.releasePointerCapture(event.pointerId);
  };
  constructor(
    host: HTMLElement,
    state: SlidePaintLayerState,
    changed: (change: SlidePaintLayerChange) => void,
  ) {
    this.#state = state;
    this.#host = document.createElement("div");
    Object.assign(this.#host.style, {
      width: "100%",
      height: "100%",
      position: "relative",
      touchAction: "none",
    });
    host.append(this.#host);
    this.#paint = new SlidePaint(
      this.#host,
      () => this.#legacyState(),
      (change) => {
        // An accepted echo must not replace a canvas mid-stroke.
        this.#state = { ...this.#state, paint: change.paint };
        if (!this.#disposed) changed({ paint: change.paint });
      },
    );
    this.#load();
    this.#host.addEventListener("pointerdown", this.#down);
    this.#host.addEventListener("pointermove", this.#move);
    this.#host.addEventListener("pointerup", this.#up);
    this.#host.addEventListener("pointercancel", this.#up);
  }
  #legacyState(): SlideState {
    const state = this.#state;
    return {
      document: {
        version: 1,
        width: state.width,
        height: state.height,
        backgrounds: [],
        cards: [],
      },
      card: 0,
      layer: "card",
      mode: "author",
      tool: "paint",
      paintTool: state.tool,
      paintColor: state.color,
      paintSize: state.size,
      selectedId: null,
      editable: state.active,
    };
  }
  #load(): void {
    this.#host.replaceChildren();
    void appendPaint(this.#host, this.#state.paint, this.#state.width, this.#state.height, "card");
    const canvas = this.#paint.canvas("card");
    if (canvas)
      Object.assign(canvas.style, {
        position: "absolute",
        inset: "0",
        width: "100%",
        height: "100%",
        imageRendering: "pixelated",
      });
  }
  update(state: SlidePaintLayerState): void {
    const reload =
      state.paint !== this.#state.paint ||
      state.width !== this.#state.width ||
      state.height !== this.#state.height;
    if (this.#paint.drawing && (!state.active || reload)) this.#paint.up();
    this.#state = state;
    if (reload) this.#load();
  }
  dispose(): void {
    this.#disposed = true;
    this.#host.removeEventListener("pointerdown", this.#down);
    this.#host.removeEventListener("pointermove", this.#move);
    this.#host.removeEventListener("pointerup", this.#up);
    this.#host.removeEventListener("pointercancel", this.#up);
    this.#host.remove();
  }
}
