// Renderer-private native realization for Slide.
//
// This module owns the card stage and all native DOM interaction below it.
// The application sees only the closed values and semantic callbacks from
// renderer/slide-contract.ts; no app modules or native nodes cross the seam.

import type {
  SlideAction,
  SlideBackground,
  SlideCard,
  SlideDocument,
  SlideHistoryAction,
  SlideImageRequest,
  SlideLayer,
  SlideObject,
  SlideObjectChange,
  SlideObjectEditRequest,
  SlidePaintChange,
  SlidePlayLink,
  SlidePlayNavigation,
  SlidePlayStop,
  SlideSelectionChange,
  SlideState,
  SlideTextEdit,
  SlideTextRun,
  SlideResult,
  SlideMode,
} from "./renderer/slide-contract.ts";
import { pdfBytesFromElementPages } from "./pdf-raster.ts";

const ERASER = "#ffffff";
const SVG_NS = "http://www.w3.org/2000/svg";

const CARD_CSS = `
.slide-stage {
  flex: 1; overflow: auto; display: flex; align-items: center; justify-content: center;
  background: rgb(var(--c-fg) / 0.06); padding: 20px;
}
.slide-card-frame {
  position: relative; background: var(--bg-input);
  border: 1px solid rgb(var(--c-fg) / 0.3); box-shadow: 0 4px 12px rgb(0 0 0 / 0.2);
}
.slide-text-format {
  position: absolute; display: none; z-index: 20; gap: 2px; padding: 2px;
  background: var(--bg-window); border: 1px solid rgb(var(--c-fg) / 0.4);
  border-radius: 4px; box-shadow: 0 2px 6px rgb(0 0 0 / 0.25);
}
.slide-text-format button {
  width: 26px; height: 22px; display: flex; align-items: center; justify-content: center; padding: 0;
}
.slide-card { position: relative; overflow: hidden; }
.slide-obj.is-selected { outline: 1px dashed rgb(var(--c-accent)); outline-offset: 2px; }
.slide-obj-text[contenteditable="true"] {
  background: var(--bg-input); box-shadow: 0 0 0 1px rgb(var(--c-accent)); outline: none;
}
.slide-obj .slide-resize {
  position: absolute; right: -4px; bottom: -4px; width: 8px; height: 8px;
  background: rgb(var(--c-accent)); cursor: var(--cursor-nwse-resize); display: none;
}
.slide-obj.is-selected .slide-resize { display: block; }
.slide-edit-bg .slide-card .slide-obj[data-layer="card"],
.slide-edit-bg .slide-card canvas.slide-paint[data-layer="card"] { opacity: 0.35; }
.slide-card .slide-obj[data-layer="card"],
.slide-card canvas.slide-paint[data-layer="card"] { opacity: 1; }
.slide-card .slide-obj[data-layer="background"],
.slide-card canvas.slide-paint[data-layer="background"] { opacity: 0.55; }
.slide-edit-bg .slide-card .slide-obj[data-layer="background"],
.slide-edit-bg .slide-card canvas.slide-paint[data-layer="background"] { opacity: 1; }
.slide-card[data-tool="text"], .slide-card[data-tool="button"],
.slide-card[data-tool="image"], .slide-card[data-tool="shape"] { cursor: var(--cursor-crosshair); }
.slide-paint-active .slide-obj { pointer-events: none; }
.slide-paint-active .slide-card { cursor: var(--cursor-crosshair); }
.slide-stage.slide-play-active { padding: 0; background: #000; }
.slide-stage.slide-play-active .slide-card-frame { border: 0; box-shadow: none; }
.slide-card canvas.slide-paint { position: absolute; inset: 0; image-rendering: pixelated; }
.slide-obj { position: absolute; box-sizing: border-box; }
.slide-obj-text { padding: 4px 6px; font: 14px/1.3 'VT323', monospace; color: rgb(var(--c-fg)); overflow: hidden; }
.slide-obj-button {
  display: flex; align-items: center; justify-content: center; background: var(--bg-button);
  border: 1px solid rgb(var(--c-fg) / 0.4); border-radius: 4px; font: 14px/1 'VT323', monospace;
  color: rgb(var(--c-fg)); user-select: none;
}
.slide-obj-shape > svg { display: block; width: 100%; height: 100%; overflow: visible; }
`;

const PRESENTATION_CSS = `
.slide-present-overlay {
  position: fixed; inset: 0; background: #000; z-index: 10000;
  display: flex; align-items: center; justify-content: center;
  cursor: var(--cursor-default);
}
.slide-present-overlay .slide-card {
  position: relative; background: #fff; transform-origin: center center; overflow: hidden;
}
.slide-present-overlay .slide-card canvas.slide-paint { position: absolute; inset: 0; image-rendering: pixelated; }
.slide-present-overlay .slide-obj { position: absolute; box-sizing: border-box; }
.slide-present-overlay .slide-obj-text {
  padding: 4px 6px; font: 14px/1.3 'VT323', monospace;
  color: rgb(var(--c-fg)); overflow: hidden;
}
.slide-present-overlay .slide-obj-button {
  display: flex; align-items: center; justify-content: center; background: var(--bg-button);
  border: 1px solid rgb(var(--c-fg) / 0.4); border-radius: 4px;
  font: 14px/1 'VT323', monospace; color: rgb(var(--c-fg)); user-select: none;
  cursor: var(--cursor-pointer);
}
.slide-present-overlay .slide-obj-shape > svg { display: block; width: 100%; height: 100%; overflow: visible; }
`;

let presentationCssInstalled = false;

function installPresentationCss(): void {
  if (presentationCssInstalled) return;
  presentationCssInstalled = true;
  const style = document.createElement("style");
  style.textContent = PRESENTATION_CSS;
  document.head.append(style);
}

export interface SlideSurfaceCallbacks {
  readonly onSelectionChange?: (change: SlideSelectionChange) => void;
  readonly onObjectChange?: (change: SlideObjectChange) => void;
  readonly onImageRequest?: (request: SlideImageRequest) => void;
  readonly onObjectEditRequest?: (request: SlideObjectEditRequest) => void;
  readonly onTextEdit?: (edit: SlideTextEdit) => void;
  readonly onPaintChange?: (change: SlidePaintChange) => void;
  readonly onHistory?: (action: SlideHistoryAction) => boolean;
  readonly onPlayLink?: (link: SlidePlayLink) => void;
  readonly onPlayNavigation?: (navigation: SlidePlayNavigation) => void;
  readonly onPlayStop?: (stop: SlidePlayStop) => void;
}

interface EditingText {
  readonly element: HTMLElement;
  readonly id: string;
  readonly layer: SlideLayer;
  readonly finish: () => void;
}

interface DragCleanup {
  (): void;
}

interface Presentation {
  readonly overlay: HTMLDivElement;
  readonly card: HTMLDivElement;
  readonly document: SlideDocument;
  index: number;
  onKey: (event: KeyboardEvent) => void;
  onResize: () => void;
}

export class DomSlideSurface {
  readonly #host: HTMLElement;
  readonly #callbacks: SlideSurfaceCallbacks;
  readonly #stage: HTMLDivElement;
  readonly #frame: HTMLDivElement;
  readonly #card: HTMLDivElement;
  readonly #formatBar: HTMLDivElement;
  readonly #style: HTMLStyleElement;
  #state: SlideState;
  #lastDocument: SlideDocument | null = null;
  #lastCard = -1;
  #lastMode: SlideState["mode"] | null = null;
  #selectedId: string | null = null;
  #editing: EditingText | null = null;
  #savedRange: Range | null = null;
  #dragCancel: DragCleanup | null = null;
  #paintDrawing = false;
  #paintLast = { x: 0, y: 0 };
  #paintStart = { x: 0, y: 0 };
  #paintSnapshot: ImageData | null = null;
  #disposed = false;
  #cleanup: Array<() => void> = [];
  #presentation: Presentation | null = null;

  constructor(host: HTMLElement, state: SlideState, callbacks: SlideSurfaceCallbacks = {}) {
    this.#host = host;
    this.#callbacks = callbacks;
    this.#state = state;
    this.#style = document.createElement("style");
    this.#style.textContent = CARD_CSS;
    host.append(this.#style);
    this.#stage = document.createElement("div");
    this.#stage.className = "slide-stage";
    this.#frame = document.createElement("div");
    this.#frame.className = "slide-card-frame";
    this.#card = document.createElement("div");
    this.#card.className = "slide-card";
    this.#card.dataset.role = "card";
    this.#card.tabIndex = 0;
    this.#formatBar = document.createElement("div");
    this.#formatBar.className = "slide-text-format";
    this.#frame.append(this.#card, this.#formatBar);
    this.#stage.append(this.#frame);
    host.append(this.#stage);
    this.#wire();
    this.update(state);
  }

  update(state: SlideState): void {
    if (this.#disposed) return;
    if (this.#paintDrawing) this.#paintUp();
    const shouldTransition =
      this.#lastMode === "present" && state.mode === "present" && state.card !== this.#lastCard;
    const needsRender =
      state.document !== this.#lastDocument ||
      state.card !== this.#lastCard ||
      state.mode !== this.#lastMode;
    if (this.#editing && (needsRender || !state.editable)) this.#stopEditing();
    this.#state = state;
    this.#selectedId = state.selectedId;
    if (needsRender) this.#render();
    else this.#syncSurfaceState();
    if (shouldTransition) this.#playTransition(this.#currentCard()?.transition);
    if (state.mode === "present" && this.#lastMode !== "present") this.#card.focus();
    this.#lastDocument = state.document;
    this.#lastCard = state.card;
    this.#lastMode = state.mode;
  }

  command(action: SlideAction): SlideResult {
    if (this.#disposed) return { type: "none" };
    if (action.type === "focus") this.#card.focus();
    else if (action.type === "start-presentation")
      this.#startPresentation(action.document, action.card);
    else if (action.type === "navigate-presentation") this.#navigatePresentation(action.card);
    else if (action.type === "stop-presentation") this.#stopPresentation();
    else if (action.type === "export-pdf") {
      return {
        type: "bytes-task",
        value: this.#exportPdf(action.document),
      };
    }
    return { type: "none" };
  }

  focus(): void {
    if (!this.#disposed) this.#card.focus();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#stopPresentation(false);
    this.#stopEditing();
    this.#dragCancel?.();
    this.#dragCancel = null;
    for (const cleanup of this.#cleanup.splice(0)) cleanup();
    this.#host.replaceChildren();
  }

  #document(): SlideDocument {
    return this.#state.document;
  }

  #renderPresentationCard(
    target: HTMLDivElement,
    slideDocument: SlideDocument,
    index: number,
  ): Promise<void> {
    const card = slideDocument.cards[index];
    if (!card) return Promise.resolve();
    const background = slideDocument.backgrounds.find(
      (candidate) => candidate.id === card.backgroundId,
    );
    target.style.width = slideDocument.width + "px";
    target.style.height = slideDocument.height + "px";
    target.replaceChildren();
    const paints = [
      this.#appendPaint(
        target,
        background?.paint,
        slideDocument.width,
        slideDocument.height,
        "background",
      ),
    ];
    for (const object of background?.objects ?? [])
      target.append(this.#objectElement(object, "background", "present"));
    paints.push(
      this.#appendPaint(target, card.paint, slideDocument.width, slideDocument.height, "card"),
    );
    for (const object of card.objects)
      target.append(this.#objectElement(object, "card", "present"));
    return Promise.all(paints).then(() => {});
  }

  #playPresentationTransition(card: HTMLElement, effect: string): void {
    if (!effect || effect === "none") return;
    const frames: Keyframe[] =
      effect === "dissolve"
        ? [{ opacity: 0 }, { opacity: 1 }]
        : effect === "wipe"
          ? [{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }]
          : effect === "iris"
            ? [{ clipPath: "circle(0% at 50% 50%)" }, { clipPath: "circle(75% at 50% 50%)" }]
            : [];
    if (!frames.length) return;
    try {
      void card.animate(frames, { duration: 320, easing: "ease-out" });
    } catch {
      /* Web Animations unavailable — fall back to an instant cut. */
    }
  }

  #navigatePresentation(index: number): void {
    const presentation = this.#presentation;
    if (!presentation) return;
    const next = Math.max(0, Math.min(Math.floor(index), presentation.document.cards.length - 1));
    if (next === presentation.index) return;
    presentation.index = next;
    this.#renderPresentationCard(presentation.card, presentation.document, next);
    this.#playPresentationTransition(
      presentation.card,
      presentation.document.cards[next]?.transition ?? "none",
    );
    this.#callbacks.onPlayNavigation?.({ card: next });
  }

  #startPresentation(slideDocument: SlideDocument, card: number): void {
    this.#stopPresentation(false);
    if (!slideDocument.cards.length) return;
    installPresentationCss();
    const overlay = document.createElement("div");
    overlay.className = "slide-present-overlay";
    const presentationCard = document.createElement("div");
    presentationCard.className = "slide-card";
    overlay.append(presentationCard);
    document.body.append(overlay);
    const presentation: Presentation = {
      overlay,
      card: presentationCard,
      document: slideDocument,
      index: Math.max(0, Math.min(Math.floor(card), slideDocument.cards.length - 1)),
      onKey: () => {},
      onResize: () => {},
    };
    presentation.onResize = () => {
      const scaleX = window.innerWidth / slideDocument.width;
      const scaleY = window.innerHeight / slideDocument.height;
      presentationCard.style.transform = `scale(${Math.min(scaleX, scaleY) * 0.95})`;
    };
    presentation.onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") this.#stopPresentation();
      else if (event.key === "ArrowRight" || event.key === " ")
        this.#navigatePresentation(presentation.index + 1);
      else if (event.key === "ArrowLeft") this.#navigatePresentation(presentation.index - 1);
      else if (event.key === "Home") this.#navigatePresentation(0);
      else if (event.key === "End") this.#navigatePresentation(slideDocument.cards.length - 1);
    };
    this.#presentation = presentation;
    void this.#renderPresentationCard(presentationCard, slideDocument, presentation.index);
    presentation.onResize();
    window.addEventListener("resize", presentation.onResize);
    window.addEventListener("keydown", presentation.onKey);
    presentationCard.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const button = target?.closest<HTMLElement>(".slide-obj-button");
      if (!button?.dataset.id) return;
      this.#callbacks.onPlayLink?.({
        id: button.dataset.id,
        layer: button.dataset.layer === "background" ? "background" : "card",
      });
    });
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) this.#stopPresentation();
    });
  }

  #stopPresentation(emit = true): void {
    const presentation = this.#presentation;
    if (!presentation) return;
    window.removeEventListener("resize", presentation.onResize);
    window.removeEventListener("keydown", presentation.onKey);
    presentation.overlay.remove();
    this.#presentation = null;
    if (emit) {
      this.#callbacks.onPlayNavigation?.({ card: presentation.index });
      this.#callbacks.onPlayStop?.({});
    }
  }

  async #exportPdf(slideDocument: SlideDocument): Promise<Uint8Array> {
    installPresentationCss();
    const holder = document.createElement("div");
    holder.className = "slide-present-overlay";
    holder.style.cssText =
      "position:absolute;left:-100000px;top:0;display:block;pointer-events:none;background:#fff;";
    document.body.append(holder);
    const pages: HTMLDivElement[] = [];
    try {
      for (let index = 0; index < slideDocument.cards.length; index++) {
        const page = document.createElement("div");
        page.className = "slide-card";
        holder.append(page);
        // Paint images are loaded asynchronously by the renderer; wait for
        // both layers before handing the connected page to html2canvas.
        await this.#renderPresentationCard(page, slideDocument, index);
        pages.push(page);
      }
      return await pdfBytesFromElementPages(pages, { background: "#ffffff" });
    } finally {
      holder.remove();
    }
  }

  #currentCard(): SlideCard | undefined {
    return this.#document().cards[this.#state.card];
  }

  #currentBackground(): SlideBackground | undefined {
    const card = this.#currentCard();
    return this.#document().backgrounds.find((bg) => bg.id === card?.backgroundId);
  }

  #objects(layer: SlideLayer): readonly SlideObject[] {
    return layer === "background"
      ? (this.#currentBackground()?.objects ?? [])
      : (this.#currentCard()?.objects ?? []);
  }

  #findObject(layer: SlideLayer, id: string | null): SlideObject | undefined {
    return this.#objects(layer).find((object) => object.id === id);
  }

  #render(): void {
    const card = this.#currentCard();
    if (!card) return;
    const background = this.#currentBackground();
    const { width, height } = this.#document();
    this.#syncSurfaceState();
    this.#card.style.width = width + "px";
    this.#card.style.height = height + "px";
    this.#card.replaceChildren();
    void this.#appendPaint(this.#card, background?.paint, width, height, "background");
    for (const object of background?.objects ?? [])
      this.#card.append(this.#objectElement(object, "background"));
    void this.#appendPaint(this.#card, card.paint, width, height, "card");
    for (const object of card.objects) this.#card.append(this.#objectElement(object, "card"));
    this.#formatBar.style.display = "none";
    this.#syncSelection();
  }

  #syncSurfaceState(): void {
    this.#stage.classList.toggle("slide-edit-bg", this.#state.layer === "background");
    this.#stage.classList.toggle("slide-play-active", this.#state.mode === "present");
    this.#stage.classList.toggle("slide-paint-active", this.#state.tool === "paint");
    this.#card.dataset.tool = this.#state.tool;
    this.#syncSelection();
  }

  #appendPaint(
    target: HTMLElement,
    dataUrl: string | undefined,
    width: number,
    height: number,
    layer: SlideLayer,
  ): Promise<void> {
    const canvas = document.createElement("canvas");
    canvas.className = "slide-paint";
    canvas.dataset.layer = layer;
    canvas.width = width;
    canvas.height = height;
    if (!dataUrl) {
      target.append(canvas);
      return Promise.resolve();
    }
    const loaded = new Promise<void>((resolve) => {
      const image = new Image();
      image.onload = () => {
        canvas.getContext("2d")?.drawImage(image, 0, 0);
        resolve();
      };
      image.onerror = () => resolve();
      image.src = dataUrl;
    });
    target.append(canvas);
    return loaded;
  }

  #objectElement(
    object: SlideObject,
    layer: SlideLayer,
    mode: SlideMode = this.#state.mode,
  ): HTMLElement {
    const element = document.createElement("div");
    element.className = "slide-obj slide-obj-" + object.kind;
    element.dataset.id = object.id;
    element.dataset.layer = layer;
    element.style.left = object.x + "px";
    element.style.top = object.y + "px";
    element.style.width = object.width + "px";
    element.style.height = object.height + "px";
    if (object.kind === "text") {
      if (object.runs?.some((run) => run.bold || run.italic || run.underline))
        this.#renderRich(element, object.runs);
      else element.textContent = object.text;
    } else if (object.kind === "button") {
      element.textContent = object.label;
    } else if (object.kind === "image") {
      const image = document.createElement("img");
      image.src = object.src;
      image.alt = object.alt;
      image.draggable = false;
      image.style.width = "100%";
      image.style.height = "100%";
      image.style.objectFit = "fill";
      element.append(image);
    } else element.append(this.#shapeSvg(object));
    if (mode === "author") {
      const handle = document.createElement("div");
      handle.className = "slide-resize";
      element.append(handle);
    }
    return element;
  }

  #shapeSvg(object: Extract<SlideObject, { kind: "shape" }>): SVGElement {
    const width = Math.max(1, object.width);
    const height = Math.max(1, object.height);
    const strokeWidth = object.strokeWidth;
    const inset = strokeWidth / 2;
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("width", "100%");
    svg.setAttribute("height", "100%");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("preserveAspectRatio", "none");
    let shape: SVGElement;
    if (object.shape === "ellipse") {
      shape = document.createElementNS(SVG_NS, "ellipse");
      shape.setAttribute("cx", String(width / 2));
      shape.setAttribute("cy", String(height / 2));
      shape.setAttribute("rx", String(Math.max(0, width / 2 - inset)));
      shape.setAttribute("ry", String(Math.max(0, height / 2 - inset)));
    } else if (object.shape === "line") {
      shape = document.createElementNS(SVG_NS, "line");
      shape.setAttribute("x1", String(inset));
      shape.setAttribute("y1", String(inset));
      shape.setAttribute("x2", String(width - inset));
      shape.setAttribute("y2", String(height - inset));
    } else {
      shape = document.createElementNS(SVG_NS, "rect");
      shape.setAttribute("x", String(inset));
      shape.setAttribute("y", String(inset));
      shape.setAttribute("width", String(Math.max(0, width - strokeWidth)));
      shape.setAttribute("height", String(Math.max(0, height - strokeWidth)));
    }
    shape.setAttribute("stroke", object.stroke);
    shape.setAttribute("stroke-width", String(strokeWidth));
    shape.setAttribute("fill", object.shape === "line" ? "none" : object.fill);
    shape.setAttribute("stroke-linecap", "round");
    svg.append(shape);
    return svg;
  }

  #syncSelection(): void {
    const selected = this.#state.mode === "author" ? this.#selectedId : null;
    for (const element of this.#card.querySelectorAll<HTMLElement>(".slide-obj")) {
      element.classList.toggle(
        "is-selected",
        element.dataset.id === selected && element.dataset.layer === this.#state.layer,
      );
    }
  }

  #wire(): void {
    this.#card.addEventListener("pointerdown", (event) => this.#pointerDown(event));
    this.#card.addEventListener("dblclick", (event) => this.#doubleClick(event));
    this.#card.addEventListener("click", (event) => this.#click(event));
    this.#card.addEventListener("keydown", (event) => this.#keyDown(event));
    const onPaintMove = (event: PointerEvent): void => this.#paintMove(event);
    const onPaintUp = (): void => this.#paintUp();
    document.addEventListener("pointermove", onPaintMove);
    document.addEventListener("pointerup", onPaintUp);
    this.#cleanup.push(() => document.removeEventListener("pointermove", onPaintMove));
    this.#cleanup.push(() => document.removeEventListener("pointerup", onPaintUp));
  }

  #pointerDown(event: PointerEvent): void {
    if (this.#disposed || this.#state.mode !== "author" || !this.#state.editable) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target || target.closest('[contenteditable="true"]')) return;
    this.#card.focus();
    if (this.#state.tool === "paint") {
      this.#paintDown(event);
      return;
    }
    const objectElement = target.closest<HTMLElement>(".slide-obj");
    const handle = target.closest<HTMLElement>(".slide-resize");
    if (objectElement && objectElement.dataset.layer !== this.#state.layer) {
      this.#emitSelection(null);
      return;
    }
    if (this.#state.tool === "pointer") {
      if (objectElement && handle) this.#resize(objectElement, event);
      else if (objectElement) {
        this.#emitSelection(objectElement.dataset.id ?? null);
        this.#move(objectElement, event);
      } else this.#emitSelection(null);
      return;
    }
    if (this.#state.tool === "image") {
      event.preventDefault();
      const rect = this.#card.getBoundingClientRect();
      this.#callbacks.onImageRequest?.({
        layer: this.#state.layer,
        x: Math.round(event.clientX - rect.left),
        y: Math.round(event.clientY - rect.top),
      });
      return;
    }
    if (
      this.#state.tool !== "text" &&
      this.#state.tool !== "button" &&
      this.#state.tool !== "shape"
    )
      return;
    const rect = this.#card.getBoundingClientRect();
    const x = Math.round(event.clientX - rect.left);
    const y = Math.round(event.clientY - rect.top);
    const object = this.#newObject(this.#state.tool, x, y);
    this.#beginCreate(object);
  }

  #newObject(tool: "text" | "button" | "shape", x: number, y: number): SlideObject {
    const id = globalThis.crypto?.randomUUID?.() ?? `slide-${Date.now()}-${Math.random()}`;
    if (tool === "text") return { id, kind: "text", x, y, width: 1, height: 1, text: "" };
    if (tool === "button")
      return { id, kind: "button", x, y, width: 1, height: 1, label: "Button" };
    return {
      id,
      kind: "shape",
      x,
      y,
      width: 1,
      height: 1,
      shape: "rect",
      stroke: "#000000",
      strokeWidth: 2,
      fill: "none",
    };
  }

  #move(element: HTMLElement, event: PointerEvent): void {
    const object = this.#findObject(this.#state.layer, element.dataset.id ?? null);
    if (!object) return;
    const startX = event.clientX;
    const startY = event.clientY;
    const originX = object.x;
    const originY = object.y;
    const move = (next: PointerEvent): void => {
      const x = clamp(originX + next.clientX - startX, 0, this.#document().width - object.width);
      const y = clamp(originY + next.clientY - startY, 0, this.#document().height - object.height);
      element.style.left = x + "px";
      element.style.top = y + "px";
    };
    this.#globalDrag(
      move,
      (up) => {
        const x = clamp(originX + up.clientX - startX, 0, this.#document().width - object.width);
        const y = clamp(originY + up.clientY - startY, 0, this.#document().height - object.height);
        if (x !== originX || y !== originY)
          this.#callbacks.onObjectChange?.({
            type: "move",
            layer: this.#state.layer,
            id: object.id,
            x,
            y,
          });
      },
      () => {
        element.style.left = originX + "px";
        element.style.top = originY + "px";
      },
    );
  }

  #beginCreate(object: SlideObject): void {
    const layer = this.#state.layer;
    const element = this.#objectElement(object, layer);
    element.classList.add("is-selected");
    const cardPaint = this.#paintCanvas("card");
    if (layer === "background" && cardPaint) this.#card.insertBefore(element, cardPaint);
    else this.#card.append(element);
    const rect = this.#card.getBoundingClientRect();
    const sizeAt = (pointer: PointerEvent): { width: number; height: number } => ({
      width: Math.max(10, Math.round(pointer.clientX - rect.left - object.x)),
      height: Math.max(10, Math.round(pointer.clientY - rect.top - object.y)),
    });
    const move = (next: PointerEvent): void => {
      const size = sizeAt(next);
      element.style.width = size.width + "px";
      element.style.height = size.height + "px";
    };
    this.#globalDrag(
      move,
      (up) => {
        const size = sizeAt(up);
        this.#callbacks.onObjectChange?.({
          type: "create",
          layer,
          object: { ...object, ...size },
        });
        this.#emitSelection(object.id);
      },
      () => element.remove(),
    );
  }

  #resize(element: HTMLElement, event: PointerEvent): void {
    const object = this.#findObject(this.#state.layer, element.dataset.id ?? null);
    if (!object) return;
    const originWidth = object.width;
    const originHeight = object.height;
    const startX = event.clientX;
    const startY = event.clientY;
    const sizeAt = (pointer: PointerEvent): { width: number; height: number } => ({
      width: Math.max(10, Math.round(originWidth + pointer.clientX - startX)),
      height: Math.max(10, Math.round(originHeight + pointer.clientY - startY)),
    });
    const move = (next: PointerEvent): void => {
      const size = sizeAt(next);
      element.style.width = size.width + "px";
      element.style.height = size.height + "px";
    };
    this.#globalDrag(
      move,
      (up) => {
        const size = sizeAt(up);
        if (size.width !== originWidth || size.height !== originHeight)
          this.#callbacks.onObjectChange?.({
            type: "resize",
            layer: this.#state.layer,
            id: object.id,
            x: object.x,
            y: object.y,
            width: size.width,
            height: size.height,
          });
      },
      () => {
        element.style.width = originWidth + "px";
        element.style.height = originHeight + "px";
      },
    );
  }

  #globalDrag(
    move: (event: PointerEvent) => void,
    up: (event: PointerEvent) => void,
    cancel: () => void,
  ): void {
    this.#dragCancel?.();
    const onMove = (event: PointerEvent): void => move(event);
    const onUp = (event: PointerEvent): void => {
      cleanup();
      up(event);
    };
    const cleanup = (): void => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onCancel);
      if (this.#dragCancel === onCancel) this.#dragCancel = null;
    };
    const onCancel = (): void => {
      cleanup();
      cancel();
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onCancel);
    this.#dragCancel = onCancel;
  }

  #doubleClick(event: MouseEvent): void {
    if (this.#state.mode !== "author" || !this.#state.editable) return;
    const target = event.target instanceof Element ? event.target : null;
    const element = target?.closest<HTMLElement>(".slide-obj");
    if (!element) return;
    const id = element.dataset.id;
    if (!id) return;
    const object = this.#findObject(this.#state.layer, id);
    if (!object) return;
    if (object.kind === "text") {
      event.stopPropagation();
      this.#beginTextEdit(element, object);
    } else if (object.kind === "button" || object.kind === "shape") {
      event.stopPropagation();
      this.#callbacks.onObjectEditRequest?.({
        layer: this.#state.layer,
        id,
        kind: object.kind,
      });
    }
  }

  #click(event: MouseEvent): void {
    if (this.#state.mode !== "present") return;
    const target = event.target instanceof Element ? event.target : null;
    const button = target?.closest<HTMLElement>(".slide-obj-button");
    if (button?.dataset.id) {
      this.#callbacks.onPlayLink?.({
        id: button.dataset.id,
        layer: button.dataset.layer === "background" ? "background" : "card",
      });
    }
  }

  #emitSelection(id: string | null): void {
    this.#selectedId = id;
    this.#syncSelection();
    this.#callbacks.onSelectionChange?.({ id, layer: this.#state.layer });
  }

  #beginTextEdit(element: HTMLElement, object: Extract<SlideObject, { kind: "text" }>): void {
    this.#stopEditing();
    element.contentEditable = "true";
    element.focus();
    this.#savedRange = null;
    const finish = (): void => {
      if (this.#editing?.element !== element) return;
      const runs = this.#serializeRich(element);
      this.#stopEditing();
      this.#callbacks.onTextEdit?.({
        layer: this.#state.layer,
        id: object.id,
        text: runs.map((run) => run.text).join(""),
        runs,
      });
    };
    element.addEventListener("blur", finish);
    this.#editing = { element, id: object.id, layer: this.#state.layer, finish };
    this.#showFormatBar(object);
  }

  #stopEditing(): void {
    const editing = this.#editing;
    if (!editing) return;
    this.#editing = null;
    editing.element.removeEventListener("blur", editing.finish);
    editing.element.contentEditable = "false";
    this.#formatBar.style.display = "none";
  }

  #showFormatBar(object: Extract<SlideObject, { kind: "text" }>): void {
    this.#formatBar.replaceChildren();
    const button = (command: string, icon: string, title: string): HTMLButtonElement => {
      const result = document.createElement("button");
      result.type = "button";
      result.title = title;
      const glyph = document.createElement("span");
      glyph.className = "px-icon " + icon;
      result.append(glyph);
      result.addEventListener("mousedown", (event) => {
        event.preventDefault();
        const selection = window.getSelection();
        if (selection?.rangeCount) this.#savedRange = selection.getRangeAt(0).cloneRange();
        this.#editing?.element.focus();
        if (this.#savedRange) {
          selection?.removeAllRanges();
          selection?.addRange(this.#savedRange);
        }
        document.execCommand(command);
      });
      return result;
    };
    this.#formatBar.append(
      button("bold", "px-bold-solid", "Bold"),
      button("italic", "px-italics-solid", "Italic"),
      button("underline", "px-underline-solid", "Underline"),
    );
    this.#formatBar.style.left = object.x + "px";
    this.#formatBar.style.top =
      (object.y >= 28 ? object.y - 28 : object.y + object.height + 4) + "px";
    this.#formatBar.style.display = "flex";
  }

  #renderRich(element: HTMLElement, runs: readonly SlideTextRun[]): void {
    element.replaceChildren();
    for (const run of runs) {
      const pieces = run.text.split("\n");
      pieces.forEach((piece, index) => {
        if (index) element.append(document.createElement("br"));
        if (!piece) return;
        const span = document.createElement("span");
        if (run.bold) span.style.fontWeight = "bold";
        if (run.italic) span.style.fontStyle = "italic";
        if (run.underline) span.style.textDecoration = "underline";
        span.textContent = piece;
        element.append(span);
      });
    }
  }

  #serializeRich(element: HTMLElement): SlideTextRun[] {
    const runs: SlideTextRun[] = [];
    const walk = (
      node: Node,
      format: { bold: boolean; italic: boolean; underline: boolean },
    ): void => {
      node.childNodes.forEach((child) => {
        if (child.nodeType === Node.TEXT_NODE) {
          if (child.nodeValue) runs.push({ text: child.nodeValue, ...format });
          return;
        }
        if (child.nodeType !== Node.ELEMENT_NODE) return;
        const childElement = child as HTMLElement;
        const tag = childElement.tagName;
        if (tag === "BR") {
          runs.push({ text: "\n", ...format });
          return;
        }
        const style = childElement.style;
        const weight = style.fontWeight || "";
        const next = {
          bold:
            format.bold ||
            tag === "B" ||
            tag === "STRONG" ||
            weight === "bold" ||
            parseInt(weight, 10) >= 600,
          italic: format.italic || tag === "I" || tag === "EM" || style.fontStyle === "italic",
          underline:
            format.underline ||
            tag === "U" ||
            style.textDecoration.includes("underline") ||
            style.textDecorationLine.includes("underline"),
        };
        if ((tag === "DIV" || tag === "P") && runs.length && runs[runs.length - 1].text !== "\n")
          runs.push({ text: "\n", ...format });
        walk(childElement, next);
      });
    };
    walk(element, { bold: false, italic: false, underline: false });
    const merged: SlideTextRun[] = [];
    for (const run of runs) {
      const last = merged[merged.length - 1];
      if (
        last &&
        last.bold === run.bold &&
        last.italic === run.italic &&
        last.underline === run.underline
      )
        merged[merged.length - 1] = { ...last, text: last.text + run.text };
      else merged.push({ ...run });
    }
    if (merged.length && merged[merged.length - 1].text === "\n") merged.pop();
    return merged;
  }

  #paintCanvas(layer: SlideLayer): HTMLCanvasElement | null {
    return this.#card.querySelector<HTMLCanvasElement>(`canvas.slide-paint[data-layer="${layer}"]`);
  }

  #paintDown(event: PointerEvent): void {
    const canvas = this.#paintCanvas(this.#state.layer);
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    event.preventDefault();
    const point = this.#paintPoint(event);
    this.#paintDrawing = true;
    this.#paintLast = point;
    this.#paintStart = point;
    const tool = this.#state.paintTool;
    const color = tool === "eraser" ? ERASER : this.#state.paintColor;
    if (tool === "pencil" || tool === "brush" || tool === "eraser")
      stampLine(
        context,
        point.x,
        point.y,
        point.x,
        point.y,
        color,
        tool === "pencil" ? 1 : this.#state.paintSize,
      );
    else if (tool === "line" || tool === "rect" || tool === "ellipse")
      this.#paintSnapshot = context.getImageData(0, 0, canvas.width, canvas.height);
    else if (tool === "fill") {
      floodFill(context, point.x, point.y, color);
      this.#paintDrawing = false;
      this.#emitPaint(canvas);
    }
  }

  #paintMove(event: PointerEvent): void {
    if (!this.#paintDrawing) return;
    const canvas = this.#paintCanvas(this.#state.layer);
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const point = this.#paintPoint(event);
    const tool = this.#state.paintTool;
    const color = tool === "eraser" ? ERASER : this.#state.paintColor;
    if (tool === "pencil" || tool === "brush" || tool === "eraser") {
      const size = tool === "pencil" ? 1 : this.#state.paintSize;
      stampLine(context, this.#paintLast.x, this.#paintLast.y, point.x, point.y, color, size);
      this.#paintLast = point;
    } else if (this.#paintSnapshot) {
      context.putImageData(this.#paintSnapshot, 0, 0);
      if (tool === "line")
        stampLine(
          context,
          this.#paintStart.x,
          this.#paintStart.y,
          point.x,
          point.y,
          color,
          this.#state.paintSize,
        );
      if (tool === "rect")
        strokeRect(
          context,
          this.#paintStart.x,
          this.#paintStart.y,
          point.x,
          point.y,
          color,
          this.#state.paintSize,
        );
      if (tool === "ellipse")
        strokeEllipse(
          context,
          this.#paintStart.x,
          this.#paintStart.y,
          point.x,
          point.y,
          color,
          this.#state.paintSize,
        );
    }
  }

  #paintUp(): void {
    if (!this.#paintDrawing) return;
    this.#paintDrawing = false;
    this.#paintSnapshot = null;
    const canvas = this.#paintCanvas(this.#state.layer);
    if (canvas) this.#emitPaint(canvas);
  }

  #paintPoint(event: PointerEvent): { x: number; y: number } {
    const rect = this.#card.getBoundingClientRect();
    return {
      x: clamp(Math.round(event.clientX - rect.left), 0, this.#document().width - 1),
      y: clamp(Math.round(event.clientY - rect.top), 0, this.#document().height - 1),
    };
  }

  #emitPaint(canvas: HTMLCanvasElement): void {
    this.#callbacks.onPaintChange?.({
      layer: this.#state.layer,
      paint: canvas.toDataURL("image/png"),
    });
  }

  #keyDown(event: KeyboardEvent): void {
    if (this.#state.mode === "present") {
      if (event.key === "ArrowRight" || event.key === " ")
        this.#navigate(this.#state.card + 1, event);
      else if (event.key === "ArrowLeft") this.#navigate(this.#state.card - 1, event);
      else if (event.key === "Home") this.#navigate(0, event);
      else if (event.key === "End") this.#navigate(this.#document().cards.length - 1, event);
      else if (event.key === "Escape") {
        event.preventDefault();
        this.#callbacks.onPlayStop?.({});
      }
      return;
    }
    if (!this.#state.editable) return;
    if (this.#editing) return;
    if ((event.ctrlKey || event.metaKey) && ["z", "y"].includes(event.key.toLowerCase())) {
      const type =
        event.key.toLowerCase() === "y" || (event.key.toLowerCase() === "z" && event.shiftKey)
          ? "redo"
          : "undo";
      if (this.#callbacks.onHistory?.({ type })) {
        event.preventDefault();
        return;
      }
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      if (this.#selectedId) {
        event.preventDefault();
        this.#callbacks.onObjectChange?.({
          type: "delete",
          layer: this.#state.layer,
          id: this.#selectedId,
        });
      }
    }
  }

  #navigate(card: number, event: KeyboardEvent): void {
    event.preventDefault();
    const next = clamp(card, 0, this.#document().cards.length - 1);
    if (next !== this.#state.card) this.#callbacks.onPlayNavigation?.({ card: next });
  }

  #playTransition(effect: string | undefined): void {
    if (!effect || effect === "none") return;
    let frames: Keyframe[];
    if (effect === "dissolve") frames = [{ opacity: 0 }, { opacity: 1 }];
    else if (effect === "wipe")
      frames = [{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }];
    else if (effect === "iris")
      frames = [{ clipPath: "circle(0% at 50% 50%)" }, { clipPath: "circle(75% at 50% 50%)" }];
    else return;
    try {
      void this.#card.animate(frames, { duration: 320, easing: "ease-out" });
    } catch {
      // An unavailable Web Animations implementation falls back to an instant cut.
    }
  }
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

function stampLine(
  context: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: string,
  size: number,
): void {
  context.fillStyle = color;
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let error = dx - dy;
  let x = x0;
  let y = y0;
  const half = Math.floor(size / 2);
  for (;;) {
    context.fillRect(x - half, y - half, size, size);
    if (x === x1 && y === y1) break;
    const twice = 2 * error;
    if (twice > -dy) {
      error -= dy;
      x += sx;
    }
    if (twice < dx) {
      error += dx;
      y += sy;
    }
  }
}

function strokeRect(
  context: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: string,
  size: number,
): void {
  stampLine(context, x0, y0, x1, y0, color, size);
  stampLine(context, x1, y0, x1, y1, color, size);
  stampLine(context, x1, y1, x0, y1, color, size);
  stampLine(context, x0, y1, x0, y0, color, size);
}

function strokeEllipse(
  context: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: string,
  size: number,
): void {
  const centerX = (x0 + x1) / 2;
  const centerY = (y0 + y1) / 2;
  const radiusX = Math.abs(x1 - x0) / 2;
  const radiusY = Math.abs(y1 - y0) / 2;
  if (radiusX < 0.5 || radiusY < 0.5) return;
  context.fillStyle = color;
  const half = Math.floor(size / 2);
  const steps = Math.max(32, Math.ceil(Math.PI * (radiusX + radiusY)));
  for (let i = 0; i <= steps; i++) {
    const angle = (i / steps) * Math.PI * 2;
    context.fillRect(
      Math.round(centerX + Math.cos(angle) * radiusX) - half,
      Math.round(centerY + Math.sin(angle) * radiusY) - half,
      size,
      size,
    );
  }
}

function floodFill(context: CanvasRenderingContext2D, x: number, y: number, color: string): void {
  const width = context.canvas.width;
  const height = context.canvas.height;
  if (x < 0 || y < 0 || x >= width || y >= height) return;
  const image = context.getImageData(0, 0, width, height);
  const data = image.data;
  const at = (px: number, py: number): number => (py * width + px) * 4;
  const seedIndex = at(x, y);
  const seed = [data[seedIndex], data[seedIndex + 1], data[seedIndex + 2], data[seedIndex + 3]];
  const match = (index: number): boolean =>
    data[index] === seed[0] &&
    data[index + 1] === seed[1] &&
    data[index + 2] === seed[2] &&
    data[index + 3] === seed[3];
  const parsed = parseColor(color);
  if (seed.every((value, index) => value === parsed[index])) return;
  const pending = [x, y];
  while (pending.length) {
    const py = pending.pop()!;
    const px = pending.pop()!;
    let left = px;
    while (left >= 0 && match(at(left, py))) left--;
    left++;
    let above = false;
    let below = false;
    for (let right = left; right < width && match(at(right, py)); right++) {
      const index = at(right, py);
      data[index] = parsed[0];
      data[index + 1] = parsed[1];
      data[index + 2] = parsed[2];
      data[index + 3] = parsed[3];
      if (py > 0) {
        const isMatch = match(at(right, py - 1));
        if (isMatch && !above) pending.push(right, py - 1);
        above = isMatch;
      }
      if (py < height - 1) {
        const isMatch = match(at(right, py + 1));
        if (isMatch && !below) pending.push(right, py + 1);
        below = isMatch;
      }
    }
  }
  context.putImageData(image, 0, 0);
}

function parseColor(color: string): [number, number, number, number] {
  const value = Number.parseInt(color.replace(/^#/, ""), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255, 255];
}
