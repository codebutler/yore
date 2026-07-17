// Burst — document (de)serialization. Pure + headless-testable: the VFS
// record's `body` is the JSON produced here, and undo/version-history both
// operate on this string form. SVG export (Phase 4) will also live here.

import {
  BurstDoc,
  type BurstStyle,
  type BurstSlice,
  type BurstSymbol,
  type BurstId,
} from "./burst-window.ts";
import { newDoc, DOC_VERSION } from "./model.ts";

/** Serialize a document to the string stored in the VFS record body. */
export function serialize(doc: BurstDoc) {
  return JSON.stringify(doc);
}

/**
 * Parse a record body back into a document. An empty/blank body yields a
 * fresh blank doc (a newly-created `burst` file). Unknown future versions
 * are migrated forward by `migrate`.
 * @param {string} [body]
 */
export function parse(body: string) {
  if (!body || !body.trim()) return newDoc();
  let raw;
  try {
    raw = JSON.parse(body);
  } catch {
    return newDoc();
  }
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.layers)) return newDoc();
  return migrate(raw);
}

// A loosely-shaped document as decoded from persisted JSON — older bodies
// may be missing `nextId`/`styles`/`slices`/`symbols` (backfilled below by
// `migrate`) or carry layers/objects with only an `id` and no other fields.
interface RawBurstLayer {
  id: BurstId;
  objects?: { id: BurstId }[];
}
export interface RawBurstDoc {
  width?: number;
  height?: number;
  bg?: string | null;
  layers: RawBurstLayer[];
  version?: number;
  nextId?: number;
  styles?: BurstStyle[];
  slices?: BurstSlice[];
  symbols?: BurstSymbol[];
}

/**
 * Bring an older document forward to DOC_VERSION. Phase 0 has only v1, so
 * this is an identity + a version stamp; new versions add cases here.
 */
export function migrate(doc: RawBurstDoc): RawBurstDoc {
  if (!doc.version || doc.version < DOC_VERSION) {
    doc.version = DOC_VERSION;
  }
  if (typeof doc.nextId !== "number") {
    // Recover a safe id source from existing ids.
    let max = 0;
    for (const layer of doc.layers || []) {
      if (typeof layer.id === "number" && layer.id > max) max = layer.id;
      for (const obj of layer.objects || []) {
        if (typeof obj.id === "number" && obj.id > max) max = obj.id;
      }
    }
    doc.nextId = max + 1;
  }
  if (!Array.isArray(doc.styles)) doc.styles = [];
  if (!Array.isArray(doc.slices)) doc.slices = [];
  if (!Array.isArray(doc.symbols)) doc.symbols = [];
  return doc;
}
