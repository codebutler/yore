// Native realization for Slide's retained author content. The player
// (`slide-surface.ts`) shares the same object and paint painters.
import type {
  SlideObjectViewState,
  SlideTextEdit,
  SlidePaintLayerState,
  SlidePaintLayerChange,
} from "./slide-contract.ts";
import {
  objectElement,
  slideObjectCss,
  slideTextEditCss,
  SlideTextEditor,
} from "../slide-object-dom.ts";
import { appendPaint, SlidePaint, type SlidePaintState } from "../slide-paint.ts";

/**
 * One standalone object. Text objects can be edited in place: the contenteditable
 * node, its selection and the format bar never leave this class.
 */
export class DomSlideObjectView {
  readonly #host: HTMLElement;
  readonly #formatBar: HTMLDivElement;
  readonly #editor: SlideTextEditor;
  #state: SlideObjectViewState;
  #element: HTMLElement | null = null;
  #rendered = "";

  constructor(
    host: HTMLElement,
    state: SlideObjectViewState,
    onTextEdit: (edit: SlideTextEdit) => void,
  ) {
    this.#host = host;
    this.#state = state;
    this.#formatBar = document.createElement("div");
    this.#formatBar.className = "slide-text-format";
    this.#editor = new SlideTextEditor(
      this.#formatBar,
      () => "card",
      onTextEdit,
      (object) => ({ left: 0, top: object.y >= 28 ? -28 : object.height + 4 }),
    );
    this.#render();
    this.#syncEditing();
  }

  #render(): void {
    const sheet = document.createElement("style");
    sheet.textContent = slideObjectCss() + slideTextEditCss();
    const object = objectElement(this.#state.object, "card");
    Object.assign(object.style, { left: "0", top: "0", width: "100%", height: "100%" });
    this.#element = object;
    this.#rendered = JSON.stringify(this.#state.object);
    this.#host.replaceChildren(sheet, object, this.#formatBar);
  }

  #syncEditing(): void {
    const object = this.#state.object;
    const wanted = this.#state.editing === true && object.kind === "text";
    if (wanted && !this.#editor.active && this.#element && object.kind === "text")
      this.#editor.begin(this.#element, object);
    else if (!wanted && this.#editor.active) this.#editor.commit();
  }

  update(state: SlideObjectViewState): void {
    this.#state = state;
    // A live edit owns the node; content echoes wait until it has ended.
    if (state.editing === true && this.#editor.active) return;
    this.#syncEditing();
    if (!this.#editor.active && JSON.stringify(state.object) !== this.#rendered) {
      this.#render();
      this.#syncEditing();
    }
  }

  dispose(): void {
    // A retiring view (card switch, remote replacement) still reports an open
    // edit; dropping the user's typing silently is never the right outcome.
    this.#editor.commit();
    this.#editor.stop();
    this.#host.replaceChildren();
  }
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
      () => this.#paintState(),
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
  #paintState(): SlidePaintState {
    const state = this.#state;
    return {
      width: state.width,
      height: state.height,
      layer: "card",
      paintTool: state.tool,
      paintColor: state.color,
      paintSize: state.size,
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
