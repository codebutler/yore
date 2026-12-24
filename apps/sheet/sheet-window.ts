// Sheet application policy. The grid itself is provided by the public Sheet
// widget; this module owns formulas, persistence, history, collaboration, and
// application-shaped image records. No app DOM or renderer internals leak here.

import { documentSaves, holdsDocument } from "../../sdk/system/documents/saves.ts";
import type { FileBase } from "../../sdk/system/files.ts";
import {
  Menu,
  Sheet,
  type Input,
  type KeyStrokeSample,
  type SheetImageAction,
  type SheetPosition,
  type SheetSelection,
} from "../../sdk/gui/toolkit.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
import { createHistory } from "../../sdk/lib/history.ts";
import { markDocumentEdited, type DocWin } from "../../sdk/system/documents.ts";
import { readById, writeById, isWritablePath } from "../../sdk/system/files.ts";
import { notify } from "../../sdk/system/notify.ts";
import { sheetContextMenu } from "./context-menu.ts";
import { recalc } from "./formula.ts";
import type { SheetViewHandle } from "./view.ts";
import {
  applyStructureEdit,
  structureEditLabel,
  structureShortcut,
  structureStrokeIsChord,
  type SheetAxis,
  type SheetStructureEdit,
  type SheetStructureKind,
} from "./structure.ts";
import {
  cellRef,
  colLetter,
  normalizeState,
  emptyBody,
  emptyBodyJson,
  summarize,
  usedBounds,
  DEFAULT_COL_WIDTH,
  DEFAULT_COLS,
  DEFAULT_ROW_HEIGHT,
  DEFAULT_ROWS,
  MIN_COL_WIDTH,
  MIN_ROW_HEIGHT,
  SAVE_DEBOUNCE_MS,
  UNDO_MAX,
  type SheetState,
  type SheetCell,
} from "./sheet-model.ts";
import {
  mapSheetImages,
  insertClipart,
  insertFancyText,
  editFancyTextById,
} from "./sheet-images.ts";
import {
  createWindowInstanceKey,
  type WindowRevertOptions,
} from "../../sdk/system/windows/state.ts";
import { environmentOf, mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { propertyAt } from "../../sdk/std/record.ts";
import type { SheetPlaceMove } from "./share-binding.ts";
import type { ShareInfo } from "../../sdk/net/yorelink/share.ts";

export type SheetWin = DocWin;

export interface SheetShareModule {
  isSharing(entry: SheetEntry): boolean;
  pushLocal(entry: SheetEntry): Promise<void>;
  stopSharing(entry: SheetEntry): Promise<void>;
}

export type SheetShareInfo = Pick<ShareInfo, "open" | "toggle" | "update" | "close">;

export interface SheetEntry {
  win: SheetWin;
  view: SheetViewHandle;
  driver: SheetDriver | null;
  id: string | null | undefined;
  path: string | null | undefined;
  history: ReturnType<typeof createHistory> | null;
  saveTimer: ReturnType<typeof setTimeout> | null;
  writable: boolean;
  isPeer: boolean;
  shareMod: SheetShareModule | null;
  shareInfo: SheetShareInfo | null;
  unfollow: (() => void) | null;
  state: SheetState;
  active: { col: number; row: number };
  selection: { startCol: number; startRow: number; endCol: number; endRow: number } | null;
  selectedImageId: string | null;
  scheduleSave: () => void;
  recordHistory: () => void;
  applyCollab: (moved: SheetPlaceMove) => void;
  structureChanged: ((edit: SheetStructureEdit) => void) | null;
}

export const sheetWindowInstanceKey = createWindowInstanceKey<SheetEntry>("sheet");

export interface SheetDriver {
  ready: Promise<void>;
  applyStyle(cmd: string): void;
  applyFmt(fmt: string): void;
  /** Insert/delete as many rows or columns as the selection spans, at it. */
  editStructure(axis: SheetAxis, kind: SheetStructureKind): void;
  insertClipart(): void;
  insertFancyText(): void;
  flushSave(): Promise<unknown> | undefined;
  scheduleSave(): void;
  applyWritability(): void;
  setPeerEditable(editable: boolean): void;
  revert(options?: WindowRevertOptions): Promise<void>;
  loadInto(): Promise<void>;
  focus(): void;
  syncHistory(): void;
  dispose(): void;
  applyCollab(moved: SheetPlaceMove): void;
}

// History panel step names for the toolbar's style toggles and image edits.
const STYLE_LABELS: Record<string, string> = {
  bold: "Bold",
  italic: "Italic",
  alignLeft: "Align Left",
  alignCenter: "Align Center",
  alignRight: "Align Right",
};
const IMAGE_ACTION_LABELS: Record<"move" | "resize" | "delete", string> = {
  move: "Move image",
  resize: "Resize image",
  delete: "Delete image",
};

function selectionFor(entry: SheetEntry): SheetSelection | null {
  const s = entry.selection;
  return s
    ? { start: { col: s.startCol, row: s.startRow }, end: { col: s.endCol, row: s.endRow } }
    : null;
}

function positionOf(entry: SheetEntry): SheetPosition {
  return { col: entry.active.col, row: entry.active.row };
}

function documentFor(state: SheetState, images: Awaited<ReturnType<typeof mapSheetImages>>) {
  return {
    version: state.version,
    cells: state.cells,
    cols: state.cols,
    rows: state.rows,
    images,
  };
}

function observeSheetFailure(completion: Promise<unknown>, label: string): void {
  void completion.then(undefined, async (error: unknown) => {
    const logger: { error(...args: unknown[]): unknown } = console;
    try {
      await logger.error(label, error);
    } catch {
      // Diagnostic failure cannot create another detached rejection.
    }
  });
}

export function createSheetDriver(sheet: Sheet, formula: Input, entry: SheetEntry): SheetDriver {
  let syncSerial = 0;
  let disposed = false;

  function ownDocumentWork(launch: () => Promise<unknown>): void {
    const owner = mountedEnvironmentOf(entry.win);
    const completion = launch();
    if (owner) owner.retirement.own(completion);
    else observeSheetFailure(completion, "[sheet] document operation failed:");
  }

  async function syncSurface(): Promise<void> {
    const serial = ++syncSerial;
    const images = await mapSheetImages(entry.state.images);
    if (disposed || serial !== syncSerial) return;
    sheet.document(documentFor(entry.state, images));
    sheet.activeCell(positionOf(entry));
    sheet.selection(selectionFor(entry));
    sheet.selectedImage(entry.selectedImageId);
    sheet.editable(entry.writable);
  }

  function syncToolbar({ keepsTyped = false } = {}): void {
    const cell = propertyAt(entry.state.cells, cellRef(entry.active.col, entry.active.row)) || {};
    const ids = new Set<string>();
    if (cell.bold) ids.add("bold");
    if (cell.italic) ids.add("italic");
    if (cell.align) ids.add("align" + cell.align.charAt(0).toUpperCase() + cell.align.slice(1));
    if (cell.fmt) ids.add("fmt:" + cell.fmt);
    entry.view.setCellRef(cellRef(entry.active.col, entry.active.row));
    entry.view.setActiveButtons(ids);
    if (keepsTyped && isFormulaTyped) return;
    formula.setValue(cell.f != null ? cell.f : cell.v == null ? "" : String(cell.v));
    isFormulaTyped = false;
  }

  /** The formula field holds what the user typed, and no cell does yet. */
  let isFormulaTyped = false;

  function updateStatus(options?: { keepsTyped: boolean }): void {
    entry.view.setStatus(summarize(entry.state), entry.path || "");
    syncToolbar(options);
  }

  function activeRange() {
    const s = entry.selection;
    if (!s)
      return {
        c0: entry.active.col,
        c1: entry.active.col,
        r0: entry.active.row,
        r1: entry.active.row,
      };
    return {
      c0: Math.min(s.startCol, s.endCol),
      c1: Math.max(s.startCol, s.endCol),
      r0: Math.min(s.startRow, s.endRow),
      r1: Math.max(s.startRow, s.endRow),
    };
  }

  function eachSelected(run: (col: number, row: number) => void): void {
    const range = activeRange();
    for (let row = range.r0; row <= range.r1; row++) {
      for (let col = range.c0; col <= range.c1; col++) run(col, row);
    }
  }

  // "B3", or "B3:C5" for a range — the History panel's step names.
  function rangeRef(c0: number, r0: number, c1: number, r1: number): string {
    const a = cellRef(c0, r0);
    return c0 === c1 && r0 === r1 ? a : `${a}:${cellRef(c1, r1)}`;
  }
  function selectedRef(): string {
    const r = activeRange();
    return rangeRef(r.c0, r.r0, r.c1, r.r1);
  }

  function setCellValue(col: number, row: number, rawText: unknown): void {
    if (!entry.writable) return;
    const ref = cellRef(col, row);
    const stringifyText = (value: unknown): string => String(value);
    const trimmed = stringifyText(rawText ?? "").trim();
    const existing = propertyAt(entry.state.cells, ref);
    const same =
      (trimmed === "" && !existing) ||
      (!!existing &&
        (existing.f === trimmed || (existing.f == null && String(existing.v ?? "") === trimmed)));
    if (!same) entry.history?.record(`${trimmed ? "Edit" : "Clear"} ${ref}`);
    if (!trimmed) Reflect.deleteProperty(entry.state.cells, ref);
    else if (trimmed.startsWith("=")) entry.state.cells[ref] = { ...existing, f: trimmed, v: 0 };
    else {
      const numeric = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(trimmed);
      const next: SheetCell = { ...existing, v: numeric ? Number(trimmed) : trimmed };
      delete next.f;
      entry.state.cells[ref] = next;
    }
    try {
      recalc(entry.state);
    } catch (err) {
      console.error("[sheet] recalc failed:", err);
    }
    ownDocumentWork(syncSurface);
    scheduleSave();
    updateStatus();
  }

  function clearCells(): void {
    if (!entry.writable) return;
    const refs: string[] = [];
    eachSelected((col, row) => {
      const ref = cellRef(col, row);
      if (propertyAt(entry.state.cells, ref)) {
        refs.push(ref);
      }
    });
    if (!refs.length) return;
    entry.history?.record(`Clear ${selectedRef()}`);
    for (const ref of refs) Reflect.deleteProperty(entry.state.cells, ref);
    try {
      recalc(entry.state);
    } catch {
      // Preserve malformed formula display.
    }
    ownDocumentWork(syncSurface);
    scheduleSave();
    updateStatus();
  }

  function fillCells(source: SheetPosition, selection: SheetSelection): void {
    if (!entry.writable) return;
    const c0 = Math.min(selection.start.col, selection.end.col);
    const c1 = Math.max(selection.start.col, selection.end.col);
    const r0 = Math.min(selection.start.row, selection.end.row);
    const r1 = Math.max(selection.start.row, selection.end.row);
    const sourceCell = propertyAt(entry.state.cells, cellRef(source.col, source.row));
    entry.history?.record(`Fill ${rangeRef(c0, r0, c1, r1)}`);
    for (let row = r0; row <= r1; row++) {
      for (let col = c0; col <= c1; col++) {
        if (col === source.col && row === source.row) continue;
        const ref = cellRef(col, row);
        if (sourceCell == null) Reflect.deleteProperty(entry.state.cells, ref);
        else entry.state.cells[ref] = { ...sourceCell };
      }
    }
    try {
      recalc(entry.state);
    } catch {
      // Preserve malformed formula display.
    }
    ownDocumentWork(syncSurface);
    scheduleSave();
    updateStatus();
  }

  function applyCellMutation(label: string, fn: (cell: SheetCell) => void): void {
    if (!entry.writable) return;
    entry.history?.record(label);
    eachSelected((col, row) => {
      const ref = cellRef(col, row);
      const cell = { ...entry.state.cells[ref] };
      fn(cell);
      const record = cell as Record<string, unknown>;
      for (const key of Object.keys(record))
        if (record[key] === undefined) Reflect.deleteProperty(record, key);
      if (Object.keys(cell).length) entry.state.cells[ref] = cell;
      else Reflect.deleteProperty(entry.state.cells, ref);
    });
    ownDocumentWork(syncSurface);
    scheduleSave();
    syncToolbar();
  }

  function applyStyle(cmd: string): void {
    // A toolbar button leaves the focus in an open cell edit: keep the edit.
    sheet.commitEdit();
    const mutators: Record<string, (cell: SheetCell) => void> = {
      bold: (cell) => {
        cell.bold = !cell.bold;
      },
      italic: (cell) => {
        cell.italic = !cell.italic;
      },
      alignLeft: (cell) => {
        cell.align = cell.align === "left" ? undefined : "left";
      },
      alignCenter: (cell) => {
        cell.align = cell.align === "center" ? undefined : "center";
      },
      alignRight: (cell) => {
        cell.align = cell.align === "right" ? undefined : "right";
      },
    };
    const mutate = propertyAt(mutators, cmd);
    if (mutate) applyCellMutation(STYLE_LABELS[cmd] ?? cmd, mutate);
  }

  function applyFmt(fmt: string): void {
    sheet.commitEdit();
    applyCellMutation(`Format ${fmt}`, (cell) => {
      cell.fmt = cell.fmt === fmt ? undefined : (fmt as SheetCell["fmt"]);
    });
  }

  // Insert above/left of the selection, or delete the rows/columns it spans —
  // as many as it covers. One history step; a refused insert changes nothing.
  function editStructure(axis: SheetAxis, kind: SheetStructureKind): void {
    if (!entry.writable) return;
    sheet.commitEdit();
    const range = activeRange();
    const edit = {
      axis,
      kind,
      at: axis === "row" ? range.r0 : range.c0,
      count: axis === "row" ? range.r1 - range.r0 + 1 : range.c1 - range.c0 + 1,
    };
    const result = applyStructureEdit(entry.state, edit);
    if (!result.ok) {
      notify(
        `Not enough room for new ${axis === "row" ? "rows" : "columns"}. Clear the last ones first.`,
        { title: "Sheet", timeout: 5000 },
      );
      return;
    }
    entry.history?.record(structureEditLabel(edit));
    entry.state = result.state;
    entry.structureChanged?.(edit);
    if (!entry.state.images.some((image) => image.id === entry.selectedImageId)) {
      entry.selectedImageId = null;
    }
    try {
      recalc(entry.state);
    } catch {
      // Preserve malformed formula display.
    }
    ownDocumentWork(syncSurface);
    scheduleSave();
    updateStatus();
  }

  function contextMenu(): Menu {
    const range = activeRange();
    return sheetContextMenu(entry.win, {
      rows: range.r1 - range.r0 + 1,
      cols: range.c1 - range.c0 + 1,
      locked: !entry.writable,
      clear: () => {
        clearCells();
      },
    });
  }

  function applyImageAction(action: SheetImageAction): void {
    if (action.type === "select") {
      entry.selectedImageId = action.imageId;
      return;
    }
    if (!entry.writable) return;
    if (action.type === "edit-request") {
      ownDocumentWork(() =>
        editFancyTextById(entry.state.images, action.imageId, entry.win).then((images) => {
          if (!images || disposed) return;
          const edited = images.find((image) => image.id === action.imageId);
          // Somebody may have deleted it while its dialog was open.
          if (!edited || !entry.state.images.some((image) => image.id === edited.id)) return;
          entry.history?.record("Edit Fancy Text");
          // The others may have changed since, and this one may have moved.
          const { text, styleId } = edited;
          entry.state.images = entry.state.images.map((image) =>
            image.id === action.imageId ? { ...image, text, styleId } : image,
          );
          ownDocumentWork(syncSurface);
          scheduleSave();
        }),
      );
      return;
    }
    const index = entry.state.images.findIndex((image) => image.id === action.imageId);
    if (index < 0) return;
    entry.history?.record(IMAGE_ACTION_LABELS[action.type]);
    const image = entry.state.images[index];
    if (!image) throw new RangeError(`Sheet image index ${String(index)} is out of range`);
    if (action.type === "delete") {
      entry.state.images.splice(index, 1);
      entry.selectedImageId = null;
    } else if (action.type === "move") image.anchor = { ...image.anchor, ...action.anchor };
    else {
      const remainingType: unknown = action.type;
      if (remainingType === "resize") {
        image.anchor = { ...image.anchor, ...action.anchor };
        image.w = action.w;
        image.h = action.h;
      }
    }
    ownDocumentWork(syncSurface);
    scheduleSave();
  }

  function serializeBody(): string {
    return JSON.stringify(entry.state);
  }

  function restore(snapshot: string): void {
    try {
      entry.state = normalizeState(JSON.parse(snapshot));
      recalc(entry.state);
    } catch (err) {
      console.error("[sheet] restore failed:", err);
      return;
    }
    entry.selectedImageId = null;
    ownDocumentWork(syncSurface);
    updateStatus();
    scheduleSave();
  }

  const saves = documentSaves(
    entry.win,
    (body, to) => {
      if (!entry.id) throw new TypeError("Sheet document has no file id");
      return writeById(entry.id, { type: "sheet", creator: "sheet", body }, to);
    },
    { file: entry.id, isBusy: () => sheet.isEditing() || isFormulaTyped },
  );

  /** Shows the file as another program left it, if the user has not gone on
   *  and it holds a spreadsheet. False: the window is as it was. */
  async function loadChanged(replacing: WindowRevertOptions["replacing"]): Promise<boolean> {
    const shown = serializeBody();
    if (!entry.id) return false;
    const rec = await readById(entry.id);
    // (What was typed is saved in a moment, and that asks whose text stays.)
    if (!rec.body || entry.saveTimer || serializeBody() !== shown) return false;
    if (!holdsDocument(rec)) throw new TypeError("The file holds no spreadsheet");
    const state = normalizeState(JSON.parse(rec.body));
    recalc(state);
    const isSame = JSON.stringify(state) === shown;
    if (!isSame) {
      if (replacing?.() === false) return false;
      entry.state = state;
    }
    saves.loaded(rec, serializeBody());
    return !isSame;
  }

  async function loadInto(): Promise<void> {
    let file: FileBase | null = null;
    let failure: unknown;
    try {
      const id = entry.id;
      const reading =
        id == null ? Promise.reject(new TypeError("Sheet document has no file id")) : readById(id);
      const rec = await reading;
      if (!holdsDocument(rec)) throw new TypeError("The file holds no spreadsheet");
      file = rec;
      entry.state = normalizeState(JSON.parse(rec.body || emptyBodyJson()));
    } catch (err) {
      failure = err;
      entry.state = emptyBody();
    }
    try {
      recalc(entry.state);
    } catch (err) {
      console.error("[sheet] recalc on load failed:", err);
    }
    if (file) saves.loaded(file, serializeBody());
    else if (entry.id != null) saves.unreadable(serializeBody(), failure);
  }

  function flushSave(): Promise<unknown> | undefined {
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (!entry.id || !entry.writable) return;
    return saves.save(serializeBody()).catch((err: unknown) => {
      console.error("[sheet] save failed:", err);
    });
  }

  function scheduleSave(): void {
    if (entry.shareMod?.isSharing(entry))
      ownDocumentWork(() => {
        const sharing = entry.shareMod;
        if (!sharing) throw new TypeError("Sheet sharing ended before publishing its local edit");
        return sharing.pushLocal(entry);
      });
    if (!entry.isPeer) markDocumentEdited(entry.win);
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => {
      const owner = mountedEnvironmentOf(entry.win);
      const saving = flushSave();
      if (saving) {
        if (owner) owner.retirement.own(saving);
        else observeSheetFailure(saving, "[sheet] detached save failed:");
      }
    }, SAVE_DEBOUNCE_MS);
  }

  function applyWritability(): void {
    entry.writable = entry.path ? isWritablePath(entry.path) : false;
    entry.view.setBanner(entry.writable ? null : "Read only");
    entry.view.setEditable(entry.writable);
    formula.readOnly(!entry.writable);
    sheet.editable(entry.writable);
  }

  function setPeerEditable(editable: boolean): void {
    entry.writable = editable;
    entry.view.setEditable(editable);
    formula.readOnly(!editable);
    sheet.editable(editable);
  }

  sheet.onSelectionChange((change) => {
    entry.active = { col: change.active.col, row: change.active.row };
    entry.selection = change.selection
      ? {
          startCol: change.selection.start.col,
          startRow: change.selection.start.row,
          endCol: change.selection.end.col,
          endRow: change.selection.end.row,
        }
      : null;
    // The classic surface refreshed only the cell reference, formula value,
    // and toolbar state when selection moved. Keep the status text on its
    // existing mutation-driven cadence as well.
    syncToolbar();
  });
  sheet.onHistory((request) => {
    if (!entry.history?.isEnabled()) return;
    if (request.action === "undo") entry.history.undo();
    else entry.history.redo();
    request.preventDefault();
  });
  sheet.onCellCommit((commit) => {
    // The active cell is the one that was edited. When somebody has just
    // inserted a row before it, the grid still has it in its old place.
    setCellValue(entry.active.col, entry.active.row, commit.text);
  });
  sheet.onCellResize((resize) => {
    if (!entry.writable) return;
    entry.history?.record(
      resize.axis === "column"
        ? `Resize column ${colLetter(resize.index)}`
        : `Resize row ${String(resize.index)}`,
    );
    if (resize.axis === "column") {
      const letter = colLetter(resize.index);
      if (resize.size === DEFAULT_COL_WIDTH) Reflect.deleteProperty(entry.state.cols, letter);
      else entry.state.cols[letter] = Math.max(MIN_COL_WIDTH, resize.size);
    } else {
      const key = String(resize.index);
      if (resize.size === DEFAULT_ROW_HEIGHT) Reflect.deleteProperty(entry.state.rows, key);
      else entry.state.rows[key] = Math.max(MIN_ROW_HEIGHT, resize.size);
    }
    ownDocumentWork(syncSurface);
    scheduleSave();
  });
  sheet.onRightClick((sample) => {
    // A right-click focuses the grid so Undo/Redo act on the document, not on
    // the formula field the user was last in.
    sheet.focus();
    openContextMenu(sample.x, sample.y, contextMenu(), environmentOf(sheet));
  });
  // The chord belongs to the window's command (Alt changes the key on a
  // Mac, so the grid names it by physical key); running the command is the
  // one path — the press is consumed so the window does not run it again.
  // An Alt chord reaches the window even from a text field, so a press made
  // while typing (a cell editor, the formula bar) is consumed and does
  // nothing: it must not insert or delete rows under the text being edited.
  // A typed AltGr character (Windows' Ctrl+Alt) on the same key is not the
  // chord, so it types.
  const structureStroke = (key: KeyStrokeSample) => {
    if (key.kind !== "down") return;
    const structure = structureShortcut(key);
    if (!structure) return;
    if (key.inText) return structureStrokeIsChord(key) ? ({ type: "consume" } as const) : undefined;
    entry.win.command(structure.id)?.run();
    return { type: "consume" } as const;
  };
  sheet.onKeyStroke(structureStroke);
  formula.onKeyStroke(structureStroke);
  sheet.onImageAction(applyImageAction);
  sheet.onClear(clearCells);
  sheet.onFill((fill) => {
    fillCells(fill.origin, fill.selection);
  });
  formula.onInput(() => {
    isFormulaTyped = true;
  });
  formula.onKeys((key) => {
    if (key.kind !== "down") return;
    if (key.key === "Enter") {
      key.preventDefault();
      setCellValue(entry.active.col, entry.active.row, formula.getValue());
      sheet.focus();
    } else if (key.key === "Escape") {
      key.preventDefault();
      syncToolbar();
      sheet.focus();
    }
  });

  entry.scheduleSave = scheduleSave;
  entry.recordHistory = () => entry.history?.record();
  entry.applyCollab = (moved) => {
    const { active, selection } = entry;
    const used = usedBounds(entry.state);
    const cols = Math.max(DEFAULT_COLS, used.maxCol);
    const rows = Math.max(DEFAULT_ROWS, used.maxRow);
    if (sheet.isEditing() || isFormulaTyped) {
      // What is being typed goes along with its cell. When somebody deleted
      // that, it goes to the next empty one below: never over other text.
      const [col, row] = [moved("col", active.col), moved("row", active.row)];
      entry.active = { col: col.place, row: row.place };
      if (col.isGone || row.isGone)
        while (propertyAt(entry.state.cells, cellRef(entry.active.col, entry.active.row)))
          entry.active.row++;
    } else {
      // What is selected stays selected when somebody inserts a row before it.
      const col = (place: number) => Math.min(cols, moved("col", place).place);
      const row = (place: number) => Math.min(rows, moved("row", place).place);
      entry.active = { col: col(active.col), row: row(active.row) };
      entry.selection = selection && {
        startCol: col(selection.startCol),
        startRow: row(selection.startRow),
        endCol: col(selection.endCol),
        endRow: row(selection.endRow),
      };
    }
    try {
      recalc(entry.state);
    } catch {
      /* preserve malformed formula display */
    }
    ownDocumentWork(syncSurface);
    updateStatus({ keepsTyped: true });
  };
  entry.history = createHistory({
    snapshot: () => serializeBody(),
    restore,
    enabled: () => !entry.shareMod?.isSharing(entry),
    max: UNDO_MAX,
  });

  const ready = (async () => {
    if (!entry.isPeer) await loadInto();
    applyWritability();
    await syncSurface();
    updateStatus();
    if (entry.isPeer) setPeerEditable(false);
    const history = entry.history;
    if (!history) throw new TypeError("Sheet history disappeared before synchronization");
    history.sync();
  })();

  const addImage = (label: string, launch: () => Promise<SheetState["images"][number] | null>) => {
    ownDocumentWork(() =>
      launch().then((image) => {
        if (!image || !entry.writable || disposed) return;
        entry.history?.record(label);
        entry.state.images.push(image);
        entry.selectedImageId = image.id;
        ownDocumentWork(syncSurface);
        scheduleSave();
      }),
    );
  };

  const driver: SheetDriver = {
    ready,
    applyStyle,
    applyFmt,
    editStructure,
    insertClipart: () => {
      addImage("Insert Clipart", () => insertClipart(() => positionOf(entry), entry.win));
    },
    insertFancyText: () => {
      addImage("Insert Fancy Text", () => insertFancyText(() => positionOf(entry), entry.win));
    },
    flushSave,
    scheduleSave,
    applyWritability,
    setPeerEditable,
    revert: async ({ ifUnedited, replacing } = {}) => {
      if (ifUnedited) {
        if (!(await loadChanged(replacing))) return;
      } else {
        replacing?.();
        await loadInto();
      }
      entry.selectedImageId = null;
      await syncSurface();
      updateStatus();
      const history = entry.history;
      if (!history) throw new TypeError("Sheet history disappeared before synchronization");
      history.sync();
    },
    loadInto,
    focus: () => sheet.focus(),
    syncHistory: () => entry.history?.sync(),
    dispose: () => {
      disposed = true;
      syncSerial++;
    },
    applyCollab: entry.applyCollab,
  };
  return driver;
}
