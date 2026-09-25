// Spreadsheet capability widget (#950).
//
// The renderer owns the grid, cell editor, image realization, and native event
// handling. Formula policy remains application-owned; this widget retains only
// value-shaped document/view state and routes semantic sheet events.

import type {
  RenderResult,
  SheetAction,
  SheetCellCommit,
  SheetClear,
  SheetDocument,
  SheetFill,
  SheetImageAction,
  SheetHistoryAction,
  SheetResize,
  SheetSelection,
  SheetSelectionChange,
  SheetState,
} from "../../../platform/renderer/types.ts";
import { Widget } from "./widget.ts";

export type {
  SheetCell,
  SheetCellCommit,
  SheetCellValue,
  SheetClear,
  SheetDocument,
  SheetFill,
  SheetImage,
  SheetImageAction,
  SheetHistoryAction,
  SheetPosition,
  SheetResize,
  SheetSelection,
  SheetSelectionChange,
  SheetState,
} from "../../../platform/renderer/types.ts";

const EMPTY_DOCUMENT: SheetDocument = {
  version: 1,
  cells: {},
  cols: {},
  rows: {},
  images: [],
};

function copyPosition(position: SheetState["active"]): SheetState["active"] {
  return {
    col: position.col,
    row: position.row,
    ...(position.dx === undefined ? {} : { dx: position.dx }),
    ...(position.dy === undefined ? {} : { dy: position.dy }),
  };
}

function copySelection(selection: SheetSelection | null): SheetSelection | null {
  return selection
    ? { start: copyPosition(selection.start), end: copyPosition(selection.end) }
    : null;
}

function copyDocument(document: SheetDocument): SheetDocument {
  return {
    version: document.version,
    cells: Object.fromEntries(
      Object.entries(document.cells).map(([address, cell]) => [address, { ...cell }]),
    ),
    cols: { ...document.cols },
    rows: { ...document.rows },
    images: document.images.map((image) => ({ ...image, anchor: copyPosition(image.anchor) })),
  };
}

export class Sheet extends Widget {
  #state: SheetState;

  constructor(document: SheetDocument = EMPTY_DOCUMENT) {
    super("sheet");
    this.#state = {
      document: copyDocument(document),
      active: { col: 1, row: 1 },
      selection: null,
      selectedImageId: null,
      editable: false,
    };
    this.content({ sheet: this.#state });
    this.grow().flexCol().minW(0).minH(0);
    this.onSheetSelectionChangeEvent((event) => {
      this.#state = {
        ...this.#state,
        active: copyPosition(event.change.active),
        selection: copySelection(event.change.selection),
      };
      this.content({ sheet: this.#state });
    });
    this.onSheetImageActionEvent((event) => {
      if (event.action.type !== "select") return;
      this.#state = { ...this.#state, selectedImageId: event.action.imageId };
      this.content({ sheet: this.#state });
    });
  }

  #setState(changes: Partial<SheetState>): this {
    this.#state = { ...this.#state, ...changes };
    return this.content({ sheet: this.#state });
  }

  #command(action: SheetAction): RenderResult | undefined {
    if (this.lifecycle !== "mounted") return;
    return this.invokeRenderer({ type: "sheet", id: this.id, action });
  }

  document(document: SheetDocument): this {
    return this.#setState({ document: copyDocument(document) });
  }

  activeCell(position: SheetState["active"]): this {
    return this.#setState({ active: copyPosition(position) });
  }

  selection(selection: SheetSelection | null): this {
    return this.#setState({ selection: copySelection(selection) });
  }

  selectedImage(imageId: string | null): this {
    return this.#setState({ selectedImageId: imageId });
  }

  editable(editable: boolean): this {
    return this.#setState({ editable });
  }

  override focus(): this {
    this.#command({ type: "focus" });
    return this;
  }

  onSelectionChange(handler: (change: SheetSelectionChange) => void): this {
    return this.onSheetSelectionChangeEvent((event) => handler(event.change));
  }

  onCellCommit(handler: (commit: SheetCellCommit) => void): this {
    return this.onSheetCellCommitEvent((event) => handler(event.commit));
  }

  onCellResize(handler: (resize: SheetResize) => void): this {
    return this.onSheetResizeEvent((event) => handler(event.resize));
  }

  onImageAction(handler: (action: SheetImageAction) => void): this {
    return this.onSheetImageActionEvent((event) => handler(event.action));
  }

  onClear(handler: (clear: SheetClear) => void): this {
    return this.onSheetClearEvent((event) => handler(event.clear));
  }

  onFill(handler: (fill: SheetFill) => void): this {
    return this.onSheetFillEvent((event) => handler(event.fill));
  }

  onHistory(handler: (action: SheetHistoryAction) => boolean): this {
    return this.onSheetHistoryEvent((event) =>
      handler(event.action) ? { type: "prevent-default" } : undefined,
    );
  }
}
