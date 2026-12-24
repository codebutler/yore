// What people who have one sheet open share, and how it gets there and back.
//
// - The cells are one Y.Map by cell, "cells": changes to different cells merge,
//   and of two changes to one cell the last one wins. Older versions share them
//   in the same way.
// - Column widths, row heights and pictures are shared in parts
//   (sdk/net/yorelink/internal/model-parts.ts): every width, every height, and
//   the place, the size and the text of every picture merge on their own.
// - Older versions share all widths as one value, and so the heights and the
//   pictures, in the map "meta". A host alone writes it, from the parts, and
//   takes over what comes in there: newer guests never write it, so whatever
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

/** What there is beside the cells. */
interface Layout {
  readonly cols: UnitMap;
  readonly rows: UnitMap;
  readonly images: readonly unknown[];
}

/** The window's sheet, as far as this binding needs it: plain JSON. */
export interface SheetShareEntry {
  state: { cells: UnitMap; cols: UnitMap; rows: UnitMap; images: unknown[] };
  /** Recalculates and shows the sheet, without a save. */
  applyCollab: () => void;
}

/** The fields of a picture that only mean something together. */
const TOGETHER = { size: ["w", "h"], text: ["text", "styleId"] };

const recordOf = (value: unknown): UnitMap => (isRecord(value) ? { ...value } : {});

const isImage = (value: unknown): value is Record<string, unknown> & { id: string } =>
  isRecord(value) && typeof value.id === "string";

function partsOf({ cols, rows, images }: Layout): ModelPart[] {
  return [
    { path: ["cols"], fields: cols },
    { path: ["rows"], fields: rows },
    ...images.filter(isImage).map(({ id, ...fields }) => ({
      path: ["images", id],
      fields: fieldsTogether(fields, TOGETHER),
    })),
  ];
}

function layoutOf(parts: readonly ModelPart[]): Layout & { images: unknown[] } {
  let cols: UnitMap = {};
  let rows: UnitMap = {};
  const images: unknown[] = [];
  for (const { path, fields } of parts) {
    const [kind, id] = path;
    if (kind === "cols") cols = { ...fields };
    else if (kind === "rows") rows = { ...fields };
    else if (kind === "images" && id !== undefined) images.push({ id, ...fieldsApart(fields) });
  }
  return { cols, rows, images };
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
  const yCells = ydoc.getMap<ModelUnit>("cells");
  const yMeta = ydoc.getMap<ModelUnit>("meta");
  const parts = sharedParts(ydoc);
  let isHost = false;
  /** The sheet here is the shared one: it was seeded, or has come in. */
  let hasJoined = false;
  let hasOlderChanges = false;
  let isApplying = false;
  let isQueued = false;
  // As last sent or taken in.
  let cells: SnapshotMap = {};
  let sent: PartsSnapshot = NO_PARTS;
  let older: Layout = { cols: {}, rows: {}, images: [] };

  const readOlder = (): Layout & { images: unknown[] } => {
    const meta = recordOf(cloneJson(readUnits(yMeta)));
    return {
      cols: recordOf(meta.cols),
      rows: recordOf(meta.rows),
      images: Array.isArray(meta.images) ? meta.images : [],
    };
  };
  const sendOlder = ({ cols, rows, images }: Layout): void => {
    const next = cloneJson({ cols, rows, images }) as Layout;
    pushUnits(yMeta, snapshotUnits({ ...older }), { ...next });
    older = next;
  };

  /** The host brings what older guests changed into the parts. */
  function takeOlder(): void {
    if (!isHost || !hasOlderChanges) return;
    hasOlderChanges = false;
    const before = snapshotParts(partsOf(older));
    older = readOlder();
    parts.send(before, partsOf(older));
  }

  function publish(): void {
    // What is shown is about to be the shared sheet; that sends the rest.
    if (isApplying || !hasJoined) return;
    const mine = cloneJson(entry.state.cells);
    // Taken for an empty sheet it would delete every cell of the others.
    if (!isRecord(mine)) throw new TypeError("A sheet's cells are a record");
    trace("publish", { cells: Object.keys(mine).length });
    // At once, so that a row goes in together with its height and pictures.
    ydoc.transact(() => {
      cells = pushUnits(yCells, cells, mine);
      if (!isHost && !parts.exists()) {
        sendOlder(entry.state);
        return;
      }
      takeOlder();
      sent = parts.send(sent, partsOf(entry.state));
      // From the parts, and not from what is shown here: others may have added
      // to them already.
      if (isHost) sendOlder(layoutOf(parts.read()));
    }, "local");
  }

  function applyRemote(): void {
    trace("apply", { origin: "remote" });
    publish();
    let layout: Layout & { images: unknown[] };
    if (isHost || parts.exists()) {
      takeOlder();
      layout = layoutOf(parts.read());
      sent = snapshotParts(partsOf(layout));
    } else {
      layout = readOlder();
      older = cloneJson(layout) as Layout;
    }
    hasJoined = true;
    isApplying = true;
    try {
      entry.state.cells = recordOf(cloneJson(readUnits(yCells)));
      entry.state.cols = layout.cols;
      entry.state.rows = layout.rows;
      entry.state.images = layout.images;
      entry.applyCollab();
      // After the recalculation, so that a new value of a formula does not
      // read as a change made here.
      cells = snapshotUnits(entry.state.cells);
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

  return {
    seed() {
      isHost = true;
      hasJoined = true;
      giveIds(entry.state.images);
      publish();
    },
    push() {
      publish();
    },
    observe() {
      parts.observe(queueApply);
      yCells.observe(heardCells);
      yMeta.observe(heardOlder);
    },
    unobserve() {
      parts.unobserve();
      yCells.unobserve(heardCells);
      yMeta.unobserve(heardOlder);
    },
  };
}
