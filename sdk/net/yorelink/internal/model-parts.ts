// A document kept as many small entries, so that what two people change at the
// same time merges. model-diff.ts shares a model as whole units (a cell, a
// card): of two changes to one unit, one is lost. Here a unit is taken apart:
//
//   Y.Map   "parts"        one entry for each thing (`cards/c1/o1`: true) and
//                          one for each of its fields (`cards/c1/o1#place`)
//   Y.Array "parts-order"  the things, in the order of the document
//
// - Two fields of one thing are two entries, so both changes stay. What only
//   has a meaning together (x, y, width and height) the caller keeps in one
//   field. Of two changes to the same field one wins, whole.
// - A thing is there while its own entry is. Nobody writes that entry again,
//   so a thing that one deletes while another changes it is deleted; the field
//   that is left over is not read.
// - Things added at the same place at the same time are all in the order.
// - Reading never writes.
//
// A caller compares with what it last sent or took in (a `PartsSnapshot`), not
// with what is shared by now: a change that came in and is not shown yet is
// thereby never taken back.
//
// Older versions do not know these two names. A document that has older sides
// too is the caller's to keep in both forms (apps/slide/share-binding.ts).
//
// Pure over the Yjs types (no DOM), so it runs under `bun test`.

import type { Y } from "../../../../vendor/yjs/yjs.mjs";
import { pushUnits, snapshotUnits, type SnapshotMap, type UnitMap } from "./model-diff.ts";

/** One thing of a document: where it belongs, by ids, and its fields. */
export interface ModelPart {
  readonly path: readonly string[];
  readonly fields: Readonly<Record<string, unknown>>;
}

/** A document's parts, for the comparison with its next state. */
export interface PartsSnapshot {
  readonly entries: SnapshotMap;
  readonly order: readonly string[];
}

export const NO_PARTS: PartsSnapshot = { entries: {}, order: [] };

export interface SharedParts {
  /** Whether anybody shares this document in parts. */
  exists(): boolean;
  /** Sends what differs from `before`, and returns the new snapshot. */
  send(before: PartsSnapshot, parts: readonly ModelPart[]): PartsSnapshot;
  /** The parts as they are shared now, in order. The values are copies. */
  read(): ModelPart[];
  /** Hears of the changes that came from others. */
  observe(changed: () => void): void;
  unobserve(): void;
}

/** A copy as the wire makes one, so that no side holds the other's objects. */
export function cloneJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

// Under a name of their own, which no field of a document has.
const TOGETHER = "@";

/** `fields` with those that only mean something together as one field, by a
 *  name for each group: `{ place: ["x", "y"] }`. */
export function fieldsTogether(
  fields: ModelPart["fields"],
  groups: Readonly<Record<string, readonly string[]>>,
): Record<string, unknown> {
  const joined: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(fields)) {
    const group = Object.keys(groups).find((name) => groups[name]?.includes(field));
    if (group === undefined) joined[field] = value;
    else {
      const name = TOGETHER + group;
      joined[name] = { ...(joined[name] as object | undefined), [field]: value };
    }
  }
  return joined;
}

/** The fields as they were before `fieldsTogether`. */
export function fieldsApart(fields: ModelPart["fields"]): Record<string, unknown> {
  const apart: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(fields)) {
    if (field.startsWith(TOGETHER)) Object.assign(apart, value);
    else apart[field] = value;
  }
  return apart;
}

const escaped = (text: string): string =>
  text.replace(/[%/#]/g, (sign) => `%${sign.charCodeAt(0).toString(16)}`);
const unescaped = (text: string): string =>
  text.replace(/%(25|2f|23)/g, (_, code: string) => String.fromCharCode(parseInt(code, 16)));

const keyOf = (path: readonly string[]): string => path.map(escaped).join("/");
const pathOf = (key: string): string[] => key.split("/").map(unescaped);

function entriesOf(parts: readonly ModelPart[]): UnitMap {
  const entries: UnitMap = {};
  for (const part of parts) {
    const key = keyOf(part.path);
    entries[key] = true;
    for (const [field, value] of Object.entries(part.fields))
      if (value !== undefined) entries[`${key}#${escaped(field)}`] = cloneJson(value);
  }
  return entries;
}

const orderOf = (parts: readonly ModelPart[]): string[] => [
  ...new Set(parts.map((part) => keyOf(part.path))),
];

export function snapshotParts(parts: readonly ModelPart[]): PartsSnapshot {
  return { entries: snapshotUnits(entriesOf(parts)), order: orderOf(parts) };
}

/** The keys of things that are in the same place, by that place. Only their
 *  order among each other has a meaning. */
function siblings(keys: readonly string[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const key of keys) {
    const parent = key.slice(0, Math.max(0, key.lastIndexOf("/")));
    const group = groups.get(parent);
    if (group) group.push(key);
    else groups.set(parent, [key]);
  }
  return groups;
}

/** Brings `order` from `before` to `next` and leaves alone what others put in
 *  meanwhile. */
function sendOrder(
  order: Y.Array<string>,
  before: readonly string[],
  next: readonly string[],
): void {
  const known = new Set(before);
  const wanted = new Set(next);
  const list = order.toArray();
  const groups = siblings(next);
  const groupsBefore = siblings(before);
  // Of what stays, these are no longer in the order that they were in.
  const moved = new Set<string>();
  for (const [parent, group] of groups) {
    const kept = (groupsBefore.get(parent) ?? []).filter((key) => wanted.has(key));
    let at = 0;
    for (const key of group) {
      if (!known.has(key)) continue;
      for (let there = kept[at]; there !== undefined && moved.has(there); there = kept[at]) at++;
      if (kept[at] === key) at++;
      else moved.add(key);
    }
  }
  for (let i = list.length - 1; i >= 0; i--) {
    const key = list[i];
    if (key === undefined || !known.has(key) || (wanted.has(key) && !moved.has(key))) continue;
    order.delete(i, 1);
    list.splice(i, 1);
  }
  // Each goes behind the one that it follows, or, if it is the first, before
  // the next that is there. (Others may have deleted either by now.)
  for (const group of groups.values()) {
    let last = -1;
    for (const [i, key] of group.entries()) {
      const found = list.indexOf(key);
      if (found >= 0) {
        last = found;
      } else if (!known.has(key) || moved.has(key)) {
        const follows = group.slice(i + 1).find((other) => list.includes(other));
        if (last >= 0) last++;
        else last = follows === undefined ? list.length : list.indexOf(follows);
        order.insert(last, [key]);
        list.splice(last, 0, key);
      }
    }
  }
}

export function sharedParts(ydoc: Y.Doc): SharedParts {
  const entries = ydoc.getMap<unknown>("parts");
  const order = ydoc.getArray<string>("parts-order");
  let heard: ((event: unknown, transaction: { origin: unknown }) => void) | null = null;

  return {
    exists: () => entries.size > 0,

    send(before, parts) {
      const next = orderOf(parts);
      let sent: SnapshotMap = {};
      ydoc.transact(() => {
        sent = pushUnits(entries, before.entries, entriesOf(parts));
        if (next.length !== before.order.length || next.some((key, i) => key !== before.order[i]))
          sendOrder(order, before.order, next);
      }, "local");
      return { entries: sent, order: next };
    },

    read() {
      const things = new Map<string, Record<string, unknown>>();
      entries.forEach((_, key) => {
        if (!key.includes("#")) things.set(key, {});
      });
      entries.forEach((value, key) => {
        const [thing = "", field] = key.split("#");
        const fields = things.get(thing);
        if (fields && field !== undefined) fields[unescaped(field)] = cloneJson(value);
      });
      const parts: ModelPart[] = [];
      const take = (key: string) => {
        const fields = things.get(key);
        if (!fields) return;
        things.delete(key);
        parts.push({ path: pathOf(key), fields });
      };
      order.forEach(take);
      // (None should be missing there. What is shared is shown all the same.)
      for (const key of [...things.keys()].sort()) take(key);
      return parts;
    },

    observe(changed) {
      heard = (_, transaction) => {
        if (transaction.origin !== "local") changed();
      };
      entries.observe(heard);
      order.observe(heard);
    },

    unobserve() {
      if (!heard) return;
      entries.unobserve(heard);
      order.unobserve(heard);
      heard = null;
    },
  };
}
