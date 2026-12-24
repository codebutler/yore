// What two people who have one deck open share, and how it gets there and back.
//
// The deck is shared in parts (sdk/net/yorelink/internal/model-parts.ts): each
// card, background and object is a thing of its own, and so is each of their
// fields. Two people on one card, two cards added at once and a text changed
// while its box is moved all merge. Of two changes to the same field one wins,
// and a card's paint is one field, since it is one picture.
//
// Older versions share whole cards, in the maps "cards", "bgs" and "meta", and
// know nothing of the parts:
//
// - An older guest at a newer host. The host alone writes the older maps, from
//   the parts, and takes over what comes in there. Newer guests never write
//   them, so whatever comes in there is an older guest's. It loses no more
//   than among older sides: of two changes to one card one may be lost.
// - A newer guest at an older host. There are no parts. The guest shares whole
//   cards too, except that a card that lost its place in the order stays.
//
// `current`, the card in view, is not shared: each person has their own.

import {
  cloneJson,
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
} from "../../sdk/net/yorelink/collab.ts";
import { isRecord } from "../../sdk/std/record.ts";
import type { Y } from "../../vendor/yjs/yjs.mjs";
import { newBackground, newCard } from "./model.ts";

// Cards, backgrounds and objects as plain JSON. What is in them the app checks;
// here only the id counts, and which of the fields belong together.
interface ShareUnit {
  id: string;
}

/** The window's deck, as far as this binding needs it. */
export interface SlideShareEntry {
  stack: {
    cards: ShareUnit[];
    backgrounds: ShareUnit[];
    width: number;
    height: number;
    current: number;
  };
  applyCollab?: () => Promise<void> | void;
  /** Commit an in-progress stroke before remote cards replace the stack. */
  endPaint?: () => void;
  /** Commit in-place text before remote cards replace the stack. */
  endText?: () => void;
}

interface Deck {
  readonly size: { readonly width: unknown; readonly height: unknown };
  readonly backgrounds: readonly ShareUnit[];
  readonly cards: readonly ShareUnit[];
}

const isUnit = (value: unknown): value is ShareUnit & Record<string, unknown> =>
  isRecord(value) && typeof value.id === "string";

const copiesOf = (values: readonly unknown[]): ShareUnit[] =>
  values.map((value) => (value === undefined ? value : cloneJson(value))).filter(isUnit);

const unitsIn = (value: unknown): (ShareUnit & Record<string, unknown>)[] =>
  Array.isArray(value) ? value.filter(isUnit) : [];

/** The fields that only mean something together, and what they are shared as. */
const TOGETHER: Readonly<Record<string, readonly string[]>> = {
  "@place": ["x", "y", "w", "h"],
  "@text": ["content", "rich"],
};

function objectPart(path: readonly string[], object: ShareUnit): ModelPart {
  const { id, ...rest } = object as ShareUnit & Record<string, unknown>;
  const fields: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(rest)) {
    const group = Object.keys(TOGETHER).find((name) => TOGETHER[name]?.includes(field));
    if (group === undefined) fields[field] = value;
    else fields[group] = { ...(fields[group] as object | undefined), [field]: value };
  }
  return { path: [...path, id], fields };
}

function objectOfPart(id: string, { kind, ...fields }: ModelPart["fields"]): ShareUnit {
  const object: Record<string, unknown> & ShareUnit = { id, kind };
  for (const [field, value] of Object.entries(fields)) {
    if (field in TOGETHER) Object.assign(object, value);
    else object[field] = value;
  }
  return object;
}

/** A card or a background, and then its objects from back to front. */
function layerParts(kind: "cards" | "backgrounds", layers: readonly ShareUnit[]): ModelPart[] {
  return layers.flatMap((layer) => {
    const { id, objects, ...fields } = layer as ShareUnit & Record<string, unknown>;
    const path = [kind, id];
    return [{ path, fields }, ...unitsIn(objects).map((object) => objectPart(path, object))];
  });
}

function partsOf(deck: Deck): ModelPart[] {
  return [
    { path: ["deck"], fields: { size: deck.size } },
    ...layerParts("backgrounds", deck.backgrounds),
    ...layerParts("cards", deck.cards),
  ];
}

function deckOf(parts: readonly ModelPart[]): Deck {
  let size: Deck["size"] = { width: undefined, height: undefined };
  const layers = {
    backgrounds: new Map<string, ShareUnit & { objects: ShareUnit[] }>(),
    cards: new Map<string, ShareUnit & { objects: ShareUnit[] }>(),
  };
  for (const { path, fields } of parts) {
    const [kind, id] = path;
    if (kind === "deck" && isRecord(fields.size))
      size = { width: fields.size.width, height: fields.size.height };
    if ((kind === "backgrounds" || kind === "cards") && id !== undefined && path.length === 2)
      layers[kind].set(id, { id, ...fields, objects: [] });
  }
  for (const { path, fields } of parts) {
    const [kind, layer, id] = path;
    if ((kind !== "backgrounds" && kind !== "cards") || layer === undefined || id === undefined)
      continue;
    // (An object without its card was added while another deleted the card.)
    layers[kind].get(layer)?.objects.push(objectOfPart(id, fields));
  }
  return { size, backgrounds: [...layers.backgrounds.values()], cards: [...layers.cards.values()] };
}

// A background that no card uses any more is dropped. While sharing it is only
// marked, for somebody may have put a card on it at the same moment.
const UNUSED = "unused";

/** The deck as people see it. It always has a card and a background, with the
 *  same ids on every side, so that they are the same ones for everybody. */
function visible(deck: Deck): Deck & { cards: ShareUnit[]; backgrounds: ShareUnit[] } {
  const used = new Set(deck.cards.map((card) => (card as { bgId?: unknown }).bgId));
  let backgrounds = deck.backgrounds
    .filter((background) => !(UNUSED in background) || used.has(background.id))
    .map((background) => {
      const { [UNUSED]: _unused, ...rest } = background as ShareUnit & Record<string, unknown>;
      return rest as ShareUnit;
    });
  if (!backgrounds.length) backgrounds = [{ ...newBackground(), id: "bg-first" }];
  const cards = deck.cards.length
    ? [...deck.cards]
    : [{ ...newCard(backgrounds[0]?.id), id: "card-first" }];
  return { size: deck.size, cards, backgrounds };
}

/** Everything in a deck has an id of its own from here on. A file made by hand
 *  may have objects without one, or two with the same. */
function giveIds(stack: SlideShareEntry["stack"]): void {
  const unique = (units: readonly { id?: unknown }[], kind: string) => {
    const taken = new Set<unknown>();
    for (const unit of units) {
      if (typeof unit.id !== "string" || taken.has(unit.id))
        unit.id = `${kind}-${crypto.randomUUID().slice(0, 8)}`;
      taken.add(unit.id);
    }
  };
  for (const [layers, kind] of [
    [stack.cards, "card"],
    [stack.backgrounds, "bg"],
  ] as const) {
    unique(layers, kind);
    for (const layer of layers) {
      const { objects } = layer as { objects?: unknown };
      if (Array.isArray(objects)) unique(objects.filter(isRecord), "obj");
    }
  }
}

const byId = (units: readonly ShareUnit[]): Record<string, unknown> =>
  Object.fromEntries(units.map((unit) => [unit.id, cloneJson(unit)]));

/** `deck` with the backgrounds that it had and has no more, marked. */
function markUnused(deck: Deck, had: readonly ShareUnit[]): Deck {
  const has = new Set(deck.backgrounds.map((background) => background.id));
  const dropped = had.filter((background) => !has.has(background.id));
  return {
    ...deck,
    backgrounds: [...deck.backgrounds, ...dropped.map((bg) => ({ ...bg, [UNUSED]: true }))],
  };
}

/** The maps in which older versions share whole cards. */
function wholeCards(ydoc: Y.Doc) {
  const yCards = ydoc.getMap<ModelUnit>("cards");
  const yBgs = ydoc.getMap<ModelUnit>("bgs");
  const yMeta = ydoc.getMap<ModelUnit>("meta");
  // As last sent or taken in.
  let cards: SnapshotMap = {};
  let bgs: SnapshotMap = {};
  let meta: SnapshotMap = {};
  let deck: Deck = { size: { width: undefined, height: undefined }, backgrounds: [], cards: [] };
  // Every card that ever had a place: one that comes back is not a new one.
  const seen = new Set<string>();
  // New cards without a place yet, by how many orders had come in by then. An
  // older side sends the card first and the order after it.
  const waiting = new Map<string, number>();
  let orders = 0;
  let stop = () => {};

  const order = (): unknown[] => {
    const ids = yMeta.get("order");
    return Array.isArray(ids) ? ids : [...yCards.keys()];
  };
  // The order is one value. When two change it at once only one of both is
  // left, and a card that the other added is not in it. Its order has come in
  // all the same by then.
  const isLeftOut = (id: string) => (waiting.get(id) ?? Infinity) < orders;

  return {
    isEmpty: () => yCards.size === 0,

    send(next: Deck) {
      deck = next;
      for (const card of next.cards) seen.add(card.id);
      ydoc.transact(() => {
        cards = pushUnits(yCards, cards, byId(next.cards));
        bgs = pushUnits(yBgs, bgs, byId(next.backgrounds));
        meta = pushUnits(yMeta, meta, { ...next.size, order: next.cards.map((card) => card.id) });
      }, "local");
    },

    /** The deck as the maps have it now, and as it was before. */
    take(): { before: Deck; now: Deck } {
      const before = deck;
      const ids = order().filter((id): id is string => typeof id === "string" && yCards.has(id));
      // A card of before that is still there keeps its place, behind the one
      // that it followed.
      const known = before.cards.map((card) => card.id);
      for (const [i, id] of known.entries()) {
        if (ids.includes(id) || !yCards.has(id)) continue;
        const behind = known
          .slice(0, i)
          .reverse()
          .find((other) => ids.includes(other));
        ids.splice(behind === undefined ? 0 : ids.indexOf(behind) + 1, 0, id);
      }
      for (const id of waiting.keys()) if (!ids.includes(id) && isLeftOut(id)) ids.push(id);
      for (const id of ids) {
        seen.add(id);
        waiting.delete(id);
      }
      deck = {
        size: { width: yMeta.get("width"), height: yMeta.get("height") },
        backgrounds: copiesOf([...yBgs.values()]),
        cards: copiesOf(ids.map((id) => yCards.get(id))),
      };
      cards = snapshotUnits(byId(deck.cards));
      bgs = snapshotUnits(byId(deck.backgrounds));
      meta = snapshotUnits(readUnits(yMeta));
      return { before, now: deck };
    },

    observe(changed: () => void) {
      const heard = (event: Y.YMapEvent<ModelUnit>, transaction: Y.Transaction) => {
        if (transaction.origin === "local") return;
        if (event.target === yMeta && event.keysChanged.has("order")) orders++;
        if (event.target === yCards) {
          // Its order may also come together with it.
          const withOrder = Array.from(transaction.changed).some(
            ([type, keys]) => (type as unknown) === yMeta && keys.has("order"),
          );
          for (const id of event.keysChanged as Set<string>) {
            if (!yCards.has(id)) waiting.delete(id);
            else if (!seen.has(id) && !order().includes(id) && !waiting.has(id))
              waiting.set(id, withOrder ? -1 : orders);
          }
        }
        changed();
      };
      const maps = [yCards, yBgs, yMeta];
      for (const map of maps) map.observe(heard);
      stop = () => {
        for (const map of maps) map.unobserve(heard);
      };
    },
    unobserve() {
      stop();
    },
  };
}

export function createSlideBinding(
  ydoc: Y.Doc,
  entry: SlideShareEntry,
  trace: (...values: unknown[]) => void = () => {},
) {
  const parts = sharedParts(ydoc);
  const whole = wholeCards(ydoc);
  let isHost = false;
  /** The deck here is the shared one: it was seeded, or has come in. */
  let hasJoined = false;
  let hasWholeChanges = false;
  let isApplying = false;
  let isQueued = false;
  let applied: Promise<void> = Promise.resolve();
  // As last sent or taken in.
  let sent: PartsSnapshot = NO_PARTS;
  let backgrounds: readonly ShareUnit[] = [];

  const mine = (): Deck => {
    const { width, height, cards, backgrounds: used } = entry.stack;
    return { size: { width, height }, cards, backgrounds: used };
  };

  /** The host brings what older guests changed into the parts. */
  function takeWhole(): void {
    if (!isHost || !hasWholeChanges) return;
    hasWholeChanges = false;
    const { before, now } = whole.take();
    parts.send(snapshotParts(partsOf(before)), partsOf(markUnused(now, before.backgrounds)));
  }

  function publish(): void {
    // What is shown is about to be the shared deck; that sends the rest.
    if (isApplying || !hasJoined) return;
    trace("publish", {
      cards: entry.stack.cards.length,
      backgrounds: entry.stack.backgrounds.length,
    });
    if (!isHost && !parts.exists()) {
      whole.send(mine());
      return;
    }
    takeWhole();
    const deck = markUnused(mine(), backgrounds);
    ({ backgrounds } = deck);
    sent = parts.send(sent, partsOf(deck));
    // From the parts, and not from what is shown here: others may have added
    // to them already.
    if (isHost) whole.send(visible(deckOf(parts.read())));
  }

  /** The shared deck as it is now, which from here on is the one to compare
   *  with. Null while there is none. */
  function receive(): Deck | null {
    if (isHost || parts.exists()) {
      takeWhole();
      const deck = deckOf(parts.read());
      sent = snapshotParts(partsOf(deck));
      ({ backgrounds } = deck);
      return deck;
    }
    return whole.isEmpty() ? null : whole.take().now;
  }

  async function applyRemote(): Promise<void> {
    trace("apply", { origin: "remote" });
    // Commit the open stroke into the shared deck before this turn is marked
    // remote. The replaced card would drop a stroke that never left here.
    entry.endPaint?.();
    publish();
    isApplying = true;
    try {
      const deck = receive();
      if (!deck) return;
      hasJoined = true;
      const { stack } = entry;
      const inView = stack.cards[stack.current]?.id;
      const { size, ...shown } = visible(deck);
      stack.cards = shown.cards;
      stack.backgrounds = shown.backgrounds;
      if (typeof size.width === "number" && Number.isFinite(size.width)) stack.width = size.width;
      if (typeof size.height === "number" && Number.isFinite(size.height))
        stack.height = size.height;
      // The card in view stays in view when others add or delete one before it.
      const at = stack.cards.findIndex((card) => card.id === inView);
      stack.current = Math.max(0, at < 0 ? Math.min(stack.current, stack.cards.length - 1) : at);
      // Leave the text editor open until the remote cards are installed.
      // Closing it first commits the draft onto the card that is about to
      // be replaced, so the typing disappears even when that object
      // survived. applyCollab commits it onto the new stack while publish()
      // is still suppressed.
      await entry.applyCollab?.();
    } finally {
      isApplying = false;
    }
    // Compared with the deck that came in, this sends a draft that applyCollab
    // wrote onto an object that still exists, and, from the host, what older
    // guests are to see.
    publish();
  }

  // One change can be heard of several times; it is shown once.
  function queueApply(): void {
    if (isQueued) return;
    isQueued = true;
    applied = applied.then(async () => {
      isQueued = false;
      try {
        await applyRemote();
      } catch (error) {
        console.error("[slide/share] remote update failed:", error);
      }
    });
  }

  return {
    seed() {
      isHost = true;
      hasJoined = true;
      giveIds(entry.stack);
      publish();
    },
    push() {
      publish();
    },
    /** Resolves once the deck in the window is the one that has come. */
    shown: () => applied,
    observe() {
      parts.observe(queueApply);
      whole.observe(() => {
        // Beside the parts these are the host's to read.
        if (!isHost && parts.exists()) return;
        hasWholeChanges = true;
        queueApply();
      });
    },
    unobserve() {
      parts.unobserve();
      whole.unobserve();
    },
  };
}
