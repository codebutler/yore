// Burst — document (de)serialization. Pure + headless-testable: the VFS
// record's `body` is the JSON produced here, and undo/version-history both
// operate on this string form. SVG export (Phase 4) will also live here.

import { isRecord } from "../../sdk/std/record.ts";
import type { BurstDoc, BurstId } from "./burst-types.ts";
import { newDoc, DOC_VERSION } from "./model.ts";

/** Serialize a document to the string stored in the VFS record body. */
export function serialize(doc: BurstDoc | null) {
  return JSON.stringify(doc);
}

/**
 * Parse a record body back into a document. An empty/blank body yields a
 * fresh blank doc (a newly-created `burst` file). Unknown future versions
 * are migrated forward by `migrate`.
 * @param {string} [body]
 */
/** Whether `body` is a drawing, or a new file's nothing. */
export function isBurstBody(body: string): boolean {
  if (!body.trim()) return true;
  try {
    return isRawBurstDoc(JSON.parse(body));
  } catch {
    return false;
  }
}

export function parse(body?: string | null) {
  if (!body || !body.trim()) return newDoc();
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return newDoc();
  }
  if (!isRawBurstDoc(raw)) return newDoc();
  return migrate(raw);
}

// A loosely-shaped document as decoded from persisted JSON — older bodies
// may be missing `nextId`/`styles`/`slices`/`symbols` (backfilled below by
// `migrate`) or carry layers/objects with only an `id` and no other fields.
interface RawBurstLayer {
  id: BurstId;
  objects?: { id: BurstId }[] | null | false | 0 | "";
}
export interface RawBurstDoc {
  width?: unknown;
  height?: unknown;
  bg?: unknown;
  layers: RawBurstLayer[];
  version?: unknown;
  nextId?: unknown;
  styles?: unknown;
  slices?: unknown;
  symbols?: unknown;
}

function hasBurstId(value: unknown): value is Record<string, unknown> & { id: BurstId } {
  return isRecord(value) && (typeof value.id === "string" || typeof value.id === "number");
}

function isRawBurstLayer(value: unknown): value is RawBurstLayer {
  if (!hasBurstId(value)) return false;
  const objects = value.objects;
  return (
    objects == null ||
    objects === false ||
    objects === 0 ||
    objects === "" ||
    (Array.isArray(objects) && objects.every(hasBurstId))
  );
}

function isRawBurstDoc(value: unknown): value is RawBurstDoc {
  return isRecord(value) && Array.isArray(value.layers) && value.layers.every(isRawBurstLayer);
}

/**
 * Bring an older document forward to DOC_VERSION. Phase 0 has only v1, so
 * this is an identity + a version stamp; new versions add cases here.
 */
export function migrate(doc: RawBurstDoc): RawBurstDoc {
  // Persisted versions can be JSON scalars: keep the original truthy future
  // value, using the numeric coercion the legacy comparison performed.
  if (!doc.version || Number(doc.version) < DOC_VERSION) {
    doc.version = DOC_VERSION;
  }
  if (typeof doc.nextId !== "number") {
    // Recover a safe id source from existing ids.
    let max = 0;
    for (const layer of doc.layers) {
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
