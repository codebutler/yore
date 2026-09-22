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
  SlideResult,
} from "./renderer/slide-contract.ts";
import { pdfBytesFromElementPages } from "./pdf-raster.ts";

import { objectElement, slideObjectCss, SlideTextEditor } from "./slide-object-dom.ts";
import { appendPaint, SlidePaint } from "./slide-paint.ts";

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
${slideObjectCss()}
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
${slideObjectCss(".slide-present-overlay ")}
.slide-present-overlay .slide-obj-button { cursor: var(--cursor-pointer); }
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
  readonly #textEditor: SlideTextEditor;
  readonly #paint: SlidePaint;
  #dragCancel: DragCleanup | null = null;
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
    this.#textEditor = new SlideTextEditor(
      this.#formatBar,
      () => this.#state.layer,
      callbacks.onTextEdit,
    );
    this.#paint = new SlidePaint(this.#card, () => this.#state, callbacks.onPaintChange);
    this.#frame.append(this.#card, this.#formatBar);
    this.#stage.append(this.#frame);
    host.append(this.#stage);
    this.#wire();
    this.update(state);
  }

  update(state: SlideState): void {
    if (this.#disposed) return;
    if (this.#paint.drawing) this.#paint.up();
    const shouldTransition =
      this.#lastMode === "present" && state.mode === "present" && state.card !== this.#lastCard;
    const needsRender =
      state.document !== this.#lastDocument ||
      state.card !== this.#lastCard ||
      state.mode !== this.#lastMode;
    if (this.#textEditor.active && (needsRender || !state.editable)) this.#textEditor.stop();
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
    this.#textEditor.stop();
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
      appendPaint(
        target,
        background?.paint,
        slideDocument.width,
        slideDocument.height,
        "background",
      ),
    ];
    for (const object of background?.objects ?? [])
      target.append(objectElement(object, "background", "present"));
    paints.push(appendPaint(target, card.paint, slideDocument.width, slideDocument.height, "card"));
    for (const object of card.objects) target.append(objectElement(object, "card", "present"));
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
    void appendPaint(this.#card, background?.paint, width, height, "background");
    for (const object of background?.objects ?? [])
      this.#card.append(objectElement(object, "background", this.#state.mode));
    void appendPaint(this.#card, card.paint, width, height, "card");
    for (const object of card.objects)
      this.#card.append(objectElement(object, "card", this.#state.mode));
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
    const onPaintMove = (event: PointerEvent): void => this.#paint.move(event);
    const onPaintUp = (): void => this.#paint.up();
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
      this.#paint.down(event);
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
    const element = objectElement(object, layer, this.#state.mode);
    element.classList.add("is-selected");
    const cardPaint = this.#paint.canvas("card");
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
      this.#textEditor.begin(element, object);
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
    if (this.#textEditor.active) return;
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
