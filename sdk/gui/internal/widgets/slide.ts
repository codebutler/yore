// Semantic Slide card-editor widget.
//
// The renderer owns card realization and native interaction. Applications
// provide value-shaped documents and receive semantic edits, so no DOM node,
// selector, or browser editing object crosses the toolkit boundary.

import type {
  RenderResult,
  SlideAction,
  SlideDocument,
  SlideHistoryAction,
  SlideImageRequest,
  SlideLayer,
  SlideMode,
  SlideObjectChange,
  SlideObjectEditRequest,
  SlidePaintChange,
  SlidePaintTool,
  SlidePlayLink,
  SlidePlayNavigation,
  SlidePlayStop,
  SlideResult,
  SlideSelectionChange,
  SlideState,
  SlideTextEdit,
  SlideTool,
} from "../../../platform/renderer/types.ts";
import { Widget } from "./widget.ts";

export type {
  SlideAction,
  SlideBackground,
  SlideCard,
  SlideDocument,
  SlideHistoryAction,
  SlideImageRequest,
  SlideLayer,
  SlideMode,
  SlideObject,
  SlideObjectChange,
  SlideObjectEditRequest,
  SlidePaintChange,
  SlidePaintTool,
  SlidePlayLink,
  SlidePlayNavigation,
  SlidePlayStop,
  SlideResult,
  SlideSelectionChange,
  SlideState,
  SlideTextEdit,
  SlideTextRun,
  SlideTool,
} from "../../../platform/renderer/types.ts";

const EMPTY_DOCUMENT: SlideDocument = {
  version: 1,
  width: 640,
  height: 400,
  backgrounds: [],
  cards: [],
};

function copyDocument(document: SlideDocument): SlideDocument {
  return {
    version: document.version,
    width: document.width,
    height: document.height,
    backgrounds: document.backgrounds.map((background) => ({
      ...background,
      objects: background.objects.map(copyObject),
    })),
    cards: document.cards.map((card) => ({
      ...card,
      objects: card.objects.map(copyObject),
    })),
  };
}

function copyObject<T extends SlideState["document"]["cards"][number]["objects"][number]>(
  object: T,
): T {
  return {
    ...object,
    ...("runs" in object && object.runs ? { runs: object.runs.map((run) => ({ ...run })) } : {}),
  } as T;
}

export class Slide extends Widget {
  #state: SlideState;

  constructor(document: SlideDocument = EMPTY_DOCUMENT) {
    super("slide");
    this.#state = {
      document: copyDocument(document),
      card: 0,
      layer: "card",
      mode: "author",
      tool: "pointer",
      paintTool: "pencil",
      paintColor: "#000000",
      paintSize: 1,
      selectedId: null,
      editable: true,
    };
    this.content({ slide: this.#state });
    this.grow().flexCol().minW(0).minH(0);

    this.onSlideSelectionChangeEvent((event) => {
      this.#state = {
        ...this.#state,
        selectedId: event.change.id,
        layer: event.change.layer,
      };
      this.content({ slide: this.#state });
    });
  }

  #setState(changes: Partial<SlideState>): this {
    this.#state = { ...this.#state, ...changes };
    return this.content({ slide: this.#state });
  }

  #command(action: SlideAction): RenderResult | undefined {
    if (this.lifecycle !== "mounted") return;
    return this.invokeRenderer({ type: "slide", id: this.id, action });
  }

  #result(action: SlideAction): SlideResult {
    const response = this.invokeRendererResult({ type: "slide", id: this.id, action });
    if (response.type !== "slide") throw new Error("renderer returned no slide result");
    return response.result;
  }

  document(document: SlideDocument): this {
    const next = copyDocument(document);
    return this.#setState({
      document: next,
      card: Math.max(0, Math.min(this.#state.card, next.cards.length - 1)),
    });
  }

  activeCard(card: number): this {
    const last = Math.max(0, this.#state.document.cards.length - 1);
    const next = Number.isFinite(card) ? Math.floor(card) : 0;
    return this.#setState({ card: Math.max(0, Math.min(next, last)) });
  }

  layer(layer: SlideLayer): this {
    return this.#setState({ layer });
  }

  mode(mode: SlideMode): this {
    return this.#setState({ mode });
  }

  tool(tool: SlideTool): this {
    return this.#setState({ tool });
  }

  paintTool(paintTool: SlidePaintTool): this {
    return this.#setState({ paintTool });
  }

  paintColor(paintColor: string): this {
    return this.#setState({ paintColor });
  }

  paintSize(paintSize: number): this {
    return this.#setState({ paintSize: Number.isFinite(paintSize) ? Math.max(1, paintSize) : 1 });
  }

  selection(selectedId: string | null): this {
    return this.#setState({ selectedId });
  }

  editable(editable: boolean): this {
    return this.#setState({ editable });
  }

  override focus(): this {
    this.#command({ type: "focus" });
    return this;
  }

  startPresentation(document: SlideDocument, card = 0): this {
    this.#command({ type: "start-presentation", document: copyDocument(document), card });
    return this;
  }

  navigatePresentation(card: number): this {
    this.#command({ type: "navigate-presentation", card });
    return this;
  }

  stopPresentation(): this {
    this.#command({ type: "stop-presentation" });
    return this;
  }

  exportPdf(document: SlideDocument): Promise<Uint8Array> {
    const result = this.#result({ type: "export-pdf", document: copyDocument(document) });
    if (result.type !== "bytes-task") throw new Error("renderer returned no Slide PDF task");
    return result.value;
  }

  onSelectionChange(handler: (change: SlideSelectionChange) => void): this {
    return this.onSlideSelectionChangeEvent((event) => handler(event.change));
  }

  onObjectChange(handler: (change: SlideObjectChange) => void): this {
    return this.onSlideObjectChangeEvent((event) => handler(event.change));
  }

  onImageRequest(handler: (request: SlideImageRequest) => void): this {
    return this.onSlideImageRequestEvent((event) => handler(event.request));
  }

  onObjectEditRequest(handler: (request: SlideObjectEditRequest) => void): this {
    return this.onSlideObjectEditRequestEvent((event) => handler(event.request));
  }

  onTextEdit(handler: (edit: SlideTextEdit) => void): this {
    return this.onSlideTextEditEvent((event) => handler(event.edit));
  }

  onPaintChange(handler: (change: SlidePaintChange) => void): this {
    return this.onSlidePaintChangeEvent((event) => handler(event.change));
  }

  onHistory(handler: (action: SlideHistoryAction) => boolean): this {
    return this.onSlideHistoryEvent((event) =>
      handler(event.action) ? { type: "prevent-default" } : undefined,
    );
  }

  onPlayLink(handler: (link: SlidePlayLink) => void): this {
    return this.onSlidePlayLinkEvent((event) => handler(event.link));
  }

  onPlayNavigation(handler: (navigation: SlidePlayNavigation) => void): this {
    return this.onSlidePlayNavigationEvent((event) => handler(event.navigation));
  }

  onPlayStop(handler: (stop: SlidePlayStop) => void): this {
    return this.onSlidePlayStopEvent((event) => handler(event.stop));
  }
}
