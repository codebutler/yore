// What people who have one sheet open share, and how it gets there and back.
//
// - The cells are one Y.Map, "grid-cells", by the ids of their row and column
//   (shared-grid.ts): changes to different cells merge, of two changes to one
//   cell the last one wins, and an inserted row moves none.
// - Rows, columns and pictures are shared in parts
//   (sdk/net/yorelink/internal/model-parts.ts): every row that is inserted or
//   deleted, every width, every height, and the place, the size and the text
//   of every picture merge on their own.
// - Older versions share the cells by their places, in the map "cells", and
//   all widths, all heights and all pictures as one value each, in the map
//   "meta". A host alone writes these, from the sheet as it is shared, and
//   takes over what comes in there: newer guests never write them, so whatever
//   comes in there is an older guest's. A newer guest at an older host finds
//   no parts and works as an older one does.

import {
  cloneJson,
  fieldsApart,
  fieldsTogether,
  NO_PARTS,
  pushUnits,
  readUnits,
  sharedParts,
  snapshotParts,
  snapshotUnits,
  type ModelPart,
  type ModelUnit,
  type PartsSnapshot,
  type SnapshotMap,
  type UnitMap,
} from "../../sdk/net/yorelink/collab.ts";
import { isRecord } from "../../sdk/std/record.ts";
import type { Y } from "../../vendor/yjs/yjs.mjs";
import type { RefShift } from "./formula.ts";
import { fromShared, newGrid, toShared, type Grid, type PlacedSheet } from "./shared-grid.ts";
import { DEFAULT_COLS, DEFAULT_ROWS } from "./sheet-model.ts";

/** Where a row or a column is now that was at `place` until now, or the next
 *  one when it is gone. */
export type SheetPlaceMove = (axis: RefShift["axis"], place: number) => number;

/** The window's sheet, as far as this binding needs it: plain JSON. */
export interface SheetShareEntry {
  state: PlacedSheet;
  /** Recalculates and shows the sheet, without a save. */
  applyCollab: (moved: SheetPlaceMove) => void;
  /** Set while the sheet is shared: the window says that rows or columns were
   *  inserted or deleted in `state`, which the cells alone do not tell. */
  structureChanged: ((edit: RefShift) => void) | null;
}

/** The fields of a picture that only mean something together. */
const TOGETHER = { size: ["w", "h"], text: ["text", "styleId"] };

const recordOf = (value: unknown): UnitMap => (isRecord(value) ? { ...value } : {});

const isImage = (value: unknown): value is Record<string, unknown> & { id: string } =>
  isRecord(value) && typeof value.id === "string";

/** All that is shared, as it is compared with what was sent before. */
interface Shared {
  readonly cells: UnitMap;
  readonly parts: readonly ModelPart[];
}

interface Sent {
  readonly cells: SnapshotMap;
  readonly parts: PartsSnapshot;
}

function sharedOf(sheet: PlacedSheet, grid: Grid): Shared {
  const { cells, lines, images } = toShared(sheet, grid);
  const ofImages = images.filter(isImage).map(({ id, ...fields }) => ({
    path: ["images", id],
    fields: fieldsTogether(fields, TOGETHER),
  }));
  return { cells, parts: [...lines, ...ofImages] };
}

const sentOf = ({ cells, parts }: Shared): Sent => ({
  cells: snapshotUnits(cells),
  parts: snapshotParts(parts),
});

const imagesOf = (parts: readonly ModelPart[]): unknown[] =>
  parts
    .filter(({ path }) => path[0] === "images" && path.length === 2)
    .map(({ path, fields }) => ({ id: path[1], ...fieldsApart(fields) }));

/** The part of a sheet that older versions share as a few large values. */
const metaOf = ({ cols, rows, images }: PlacedSheet): UnitMap => ({ cols, rows, images });

/** A copy without what JSON does not have. */
function copyOf({ cells, cols, rows, images }: PlacedSheet): PlacedSheet {
  const copy = cloneJson({ cells, cols, rows, images }) as PlacedSheet;
  // Taken for an empty sheet it would delete every cell of the others.
  if (!isRecord(copy.cells)) throw new TypeError("A sheet's cells are a record");
  return copy;
}

/** Every picture has an id of its own from here on. A file made by hand may
 *  have some without one, or two with the same. */
function giveIds(images: readonly unknown[]): void {
  const taken = new Set<unknown>();
  for (const image of images) {
    if (!isRecord(image)) continue;
    if (typeof image.id !== "string" || taken.has(image.id))
      image.id = `img_${crypto.randomUUID().slice(0, 8)}`;
    taken.add(image.id);
  }
}

export function createSheetBinding(
  ydoc: Y.Doc,
  entry: SheetShareEntry,
  trace: (...values: unknown[]) => void = () => {},
) {
  const yGridCells = ydoc.getMap<ModelUnit>("grid-cells");
  const parts = sharedParts(ydoc);
  const yCells = ydoc.getMap<ModelUnit>("cells");
  const yMeta = ydoc.getMap<ModelUnit>("meta");
  let isHost = false;
  /** The sheet here is the shared one: it was seeded, or has come in. */
  let hasJoined = false;
  let hasOlderChanges = false;
  let isApplying = false;
  let isQueued = false;
  /** The rows and columns of what is shown here. */
  let grid = newGrid();
  // As last sent or taken in.
  let sent: Sent = { cells: {}, parts: NO_PARTS };
  let older: PlacedSheet = { cells: {}, cols: {}, rows: {}, images: [] };
  let olderGrid = grid;

  const isAtOlderHost = () => !isHost && !parts.exists();

  const send = (before: Sent, { cells, parts: next }: Shared): Sent => ({
    cells: pushUnits(yGridCells, before.cells, cells),
    parts: parts.send(before.parts, next),
  });
  const read = (): { grid: Grid; sheet: PlacedSheet } => {
    const all = parts.read();
    return fromShared(all, recordOf(cloneJson(readUnits(yGridCells))), imagesOf(all));
  };

  const readOlder = (): PlacedSheet => {
    const meta = recordOf(cloneJson(readUnits(yMeta)));
    return {
      cells: recordOf(cloneJson(readUnits(yCells))),
      cols: recordOf(meta.cols),
      rows: recordOf(meta.rows),
      images: Array.isArray(meta.images) ? meta.images : [],
    };
  };
  const sendOlder = (sheet: PlacedSheet): void => {
    pushUnits(yCells, snapshotUnits(older.cells), sheet.cells);
    pushUnits(yMeta, snapshotUnits(metaOf(older)), metaOf(sheet));
    older = sheet;
  };

  /** The host brings what older guests changed to where it belongs. */
  function takeOlder(): void {
    if (!isHost || !hasOlderChanges) return;
    hasOlderChanges = false;
    const before = sentOf(sharedOf(older, olderGrid));
    older = readOlder();
    send(before, sharedOf(older, olderGrid));
  }

  function publish(): void {
    // What is shown is about to be the shared sheet; that sends the rest.
    if (isApplying || !hasJoined) return;
    const mine = copyOf(entry.state);
    trace("publish", { cells: Object.keys(mine.cells).length });
    // At once, so that a row goes in together with its height and pictures.
    ydoc.transact(() => {
      if (isAtOlderHost()) {
        sendOlder(mine);
        return;
      }
      takeOlder();
      const next = sharedOf(mine, grid);
      sent = send(sent, next);
      grid = { ...grid, cells: next.cells };
      if (!isHost) return;
      // From what is shared, and not from what is shown here: others may have
      // added to it already.
      const all = read();
      olderGrid = all.grid;
      sendOlder(all.sheet);
    }, "local");
  }

  function applyRemote(): void {
    trace("apply", { origin: "remote" });
    publish();
    const before = grid;
    const isOlder = isAtOlderHost();
    let sheet: PlacedSheet;
    if (isOlder) sheet = readOlder();
    else {
      takeOlder();
      ({ grid, sheet } = read());
    }
    hasJoined = true;
    isApplying = true;
    try {
      Object.assign(entry.state, sheet);
      entry.applyCollab((axis, place) => {
        const [from, to, size] =
          axis === "row"
            ? [before.rows, grid.rows, DEFAULT_ROWS]
            : [before.cols, grid.cols, DEFAULT_COLS];
        return Math.max(1, Math.min(size, to.near(from.at(place), 1) ?? place));
      });
      // After the recalculation, so that a new value of a formula does not
      // read as a change made here.
      const shown = copyOf(entry.state);
      if (isOlder) older = shown;
      else {
        const next = sharedOf(shown, grid);
        sent = sentOf(next);
        grid = { ...grid, cells: next.cells };
      }
    } finally {
      isApplying = false;
    }
    // What a newer guest changed goes on to older ones.
    if (isHost) publish();
  }

  // One change can be heard of several times; it is shown once.
  function queueApply(): void {
    if (isQueued) return;
    isQueued = true;
    queueMicrotask(() => {
      isQueued = false;
      try {
        applyRemote();
      } catch (error) {
        console.error("[sheet/share] remote update failed:", error);
      }
    });
  }

  const heardCells = (_: unknown, transaction: { origin: unknown }) => {
    if (transaction.origin !== "local") queueApply();
  };
  const heardOlder = (_: unknown, transaction: { origin: unknown }) => {
    // Beside the parts these are the host's to read.
    if (transaction.origin === "local" || (!isHost && parts.exists())) return;
    hasOlderChanges = true;
    queueApply();
  };
  entry.structureChanged = (edit) => {
    const kind = edit.axis === "row" ? "rows" : "cols";
    grid = { ...grid, [kind]: grid[kind].edited(edit) };
  };

  return {
    seed() {
      isHost = true;
      hasJoined = true;
      grid = newGrid();
      giveIds(entry.state.images);
      publish();
    },
    push() {
      publish();
      // A row that was left out may have room now.
      if (grid.rows.leftOut.size || grid.cols.leftOut.size) queueApply();
    },
    observe() {
      parts.observe(queueApply);
      yGridCells.observe(heardCells);
      yCells.observe(heardOlder);
      yMeta.observe(heardOlder);
    },
    unobserve() {
      entry.structureChanged = null;
      parts.unobserve();
      yGridCells.unobserve(heardCells);
      yCells.unobserve(heardOlder);
      yMeta.unobserve(heardOlder);
    },
  };
}
