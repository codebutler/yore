// Sheet's collab surface — per-cell real-time sync. Cells sync over a
// Y.Map keyed by cell ref, so concurrent edits to *different* cells merge;
// edits to the *same* cell are last-writer-wins (fine at cell granularity).
// Column widths, row heights, and floating images sync coarsely through a
// small 'meta' map (each is replaced wholesale on change). Transport is
// handled by sdk/net/yorelink/internal/yorelink-doc.js; the keyed diffing by model-diff.js.
//
// Values are deep-cloned crossing the CRDT boundary in both directions, so
// the live model (which recalc mutates in place) and the Y.Map never share
// references.

import { isRecord } from "../../sdk/std/record.ts";
import { createYoreLink } from "../../sdk/net/yorelink/internal/yorelink-doc.ts";
import {
  snapshotUnits,
  pushUnits,
  readUnits,
  type UnitMap,
  type ModelUnit,
} from "../../sdk/net/yorelink/internal/model-diff.ts";
import { type Y } from "../../vendor/yjs/yjs.mjs";

// Structural slice of SheetEntry (apps/sheet/sheet-window.ts) this binding
// needs. `state`'s fields are kept as the loose model-diff `UnitMap` shape
// (not the app's real `SheetState` — cells/cols/rows come back off the wire
// as plain JSON) rather than importing the app's model type here.
interface SheetShareEntry {
  state: {
    cells: UnitMap;
    cols: UnitMap;
    rows: UnitMap;
    images: unknown[];
  };
  applyCollab: () => void;
}

function cloneUnits(value: unknown): UnitMap {
  const cloned: unknown = JSON.parse(JSON.stringify(value));
  if (!isRecord(cloned)) throw new TypeError("Sheet collaboration requires a unit map");
  return cloned;
}

function cloneImages(value: unknown[]): unknown[] {
  const cloned: unknown = JSON.parse(JSON.stringify(value));
  if (!Array.isArray(cloned)) throw new TypeError("Sheet collaboration requires an image array");
  const images: unknown[] = cloned;
  return images;
}
const metaOf = (state: { cols: UnitMap; rows: UnitMap; images: unknown[] }) => ({
  cols: state.cols,
  rows: state.rows,
  images: state.images,
});

const collab = createYoreLink<SheetShareEntry>({
  appId: "yore-sheet",
  scheme: "sheet",
  createBinding({ ydoc, entry, trace }) {
    const yCells = ydoc.getMap<ModelUnit>("cells");
    const yMeta = ydoc.getMap<ModelUnit>("meta");
    let cellsSnap = {};
    let metaSnap = {};
    let applyingRemote = false;
    let applyQueued = false;

    function applyRemote() {
      trace("apply", { origin: "remote" });
      applyingRemote = true;
      try {
        entry.state.cells = cloneUnits(readUnits(yCells));
        const meta = readUnits(yMeta);
        entry.state.cols = meta.cols ? cloneUnits(meta.cols) : {};
        entry.state.rows = meta.rows ? cloneUnits(meta.rows) : {};
        entry.state.images = Array.isArray(meta.images) ? cloneImages(meta.images) : [];
        entry.applyCollab(); // recalc + re-render (no save)
        // Snapshot AFTER recalc so recomputed formula values don't read as
        // local changes on the next push.
        cellsSnap = snapshotUnits(entry.state.cells);
        metaSnap = snapshotUnits(metaOf(entry.state));
      } finally {
        applyingRemote = false;
      }
    }

    // Coalesce the cells + meta observers firing within one transaction
    // into a single re-render on the microtask tick.
    function queueApply() {
      if (applyQueued) return;
      applyQueued = true;
      Promise.resolve()
        .then(() => {
          applyQueued = false;
          applyRemote();
        })
        .catch((error: unknown) => {
          console.error("[sheet/share] remote update failed:", error);
        });
    }
    const onRemote = (_event: Y.YMapEvent<ModelUnit>, transaction: { origin: string }) => {
      if (transaction.origin === "local") return; // ignore our own writes
      queueApply();
    };

    return {
      seed() {
        cellsSnap = pushUnits(yCells, {}, cloneUnits(entry.state.cells));
        metaSnap = pushUnits(yMeta, {}, cloneUnits(metaOf(entry.state)));
      },
      push() {
        if (applyingRemote) return;
        trace("publish", { cells: Object.keys(entry.state.cells).length });
        cellsSnap = pushUnits(yCells, cellsSnap, cloneUnits(entry.state.cells));
        metaSnap = pushUnits(yMeta, metaSnap, cloneUnits(metaOf(entry.state)));
      },
      observe() {
        yCells.observe(onRemote);
        yMeta.observe(onRemote);
      },
      unobserve() {
        try {
          yCells.unobserve(onRemote);
        } catch {}
        try {
          yMeta.unobserve(onRemote);
        } catch {}
      },
    };
  },
});

export const { isSharing, startHost, startPeer, stopSharing, stopActive, pushLocal } = collab;
