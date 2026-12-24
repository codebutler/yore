// Guests with an older Yore, who read and write a page only as HTML. While one
// is there, the host writes the shared page as HTML for them, and takes what
// they change of it into the shared page.
//
// Their HTML merges with the host's letter by letter, and that can break its
// markup, so it is never taken as the page. An older Yore puts its whole page
// beside every change, and the host its mark beside every writing: the entry an
// older guest's page takes the place of is the last writing it had seen. So the
// host knows what it changed, and the others' work is never in question. Where
// this does not add up, the change is not taken, and the older guest sees the
// shared page again. That happens to two older guests who type at the same time.
//
// To be deleted with everything that names it once no such Yore is left.

import { Y, type awarenessProtocol } from "../../vendor/yjs/yjs.mjs";
import { richInnerHtml } from "../../sdk/gui/rich-text-codec.ts";
import { applyWordDiff, wordSplices } from "../../sdk/net/yorelink/collab.ts";
import type { PageReceipt, PageShareEntry } from "./share-binding.ts";
import { sharedPage } from "./share-document.ts";
import { sharedHtml } from "./share-html.ts";
import { sequenceOf, treeOf } from "./share-sequence.ts";

/** In the presence of whoever needs no HTML. */
const NEWER = "page";
/** What the host writes here itself. */
const HOST = "older";
/** Of two entries at once Yjs keeps the one of the higher client, and a guest's
 *  is always below this one. */
const HOST_CLIENT = 2 ** 32;
/** How long the HTML can be behind the page. */
const BEHIND_MS = 200;
const NOTHING = Y.encodeStateVector(new Y.Doc());
const NO_UPDATE = Y.encodeStateAsUpdate(new Y.Doc());

export function sayNewer(awareness: awarenessProtocol.Awareness): void {
  awareness.setLocalStateField(NEWER, 1);
}

/** The page an older guest put beside a change. */
interface Said {
  readonly item: Y.Item;
  readonly page: PageReceipt;
}
interface OlderGuest {
  /** The shared document as this guest has it. */
  readonly doc: Y.Doc;
  /** How many of the host's writings are in it. */
  writings: number;
  /** Its own last entry. */
  last: string;
}
const nameOf = ({ client, clock }: Y.ID): string => `${String(client)} ${String(clock)}`;

/** What an older guest said in `transaction`. Read before Yjs lets go of what
 *  the host has already written over. */
function saidIn(transaction: Y.Transaction): Said | null {
  const { beforeState, afterState, doc } = transaction;
  for (const [client, end] of afterState) {
    const start = beforeState.get(client) ?? 0;
    const all = doc.store.clients.get(client) ?? [];
    for (let at = end > start ? all.length - 1 : -1; at >= 0; at--) {
      const item = all[at];
      if (!item || item.id.clock < start) break;
      if (!(item instanceof Y.Item) || item.parentSub !== "snapshot") continue;
      const page: unknown = item.content.getContent()[0];
      if (page && typeof page === "object" && "html" in page && typeof page.html === "string")
        return { item, page: page as PageReceipt };
    }
  }
  return null;
}

export function serveOlderGuests({
  ydoc,
  awareness,
  entry,
  trace,
}: {
  ydoc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  entry: PageShareEntry;
  trace: (...values: unknown[]) => void;
}): { stop: () => void } {
  const { text: html } = sharedHtml(ydoc);
  const marks = ydoc.getMap<unknown>("page-tree-v1");
  const guests = new Map<number, OlderGuest>();
  /** Everything that came to the shared document up to each writing. */
  const writings: { readonly name: string; readonly update: Uint8Array }[] = [];
  let written: Uint8Array = NOTHING;
  const arrived: { readonly update: Uint8Array; readonly said: Said | null }[] = [];
  let said: Said | null = null;
  let isServing = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  /** Writes the page as HTML, with a mark that no Yore takes for a page. */
  const write = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    const page = richInnerHtml(treeOf(sharedPage(ydoc).read()));
    const { clientID } = ydoc;
    const name = nameOf({ client: HOST_CLIENT, clock: Y.getState(ydoc.store, HOST_CLIENT) });
    ydoc.clientID = HOST_CLIENT;
    try {
      ydoc.transact(() => {
        marks.set("snapshot", { html: null });
        applyWordDiff(html, html.toString(), page);
      }, HOST);
    } finally {
      ydoc.clientID = clientID;
    }
    writings.push({ name, update: Y.encodeStateAsUpdate(ydoc, written) });
    written = Y.encodeStateVector(ydoc);
  };

  /** How many writings a guest had seen when it said `item`; null where it took
   *  the place of something that is not known. */
  const seenBy = ({ last, writings: known }: OlderGuest, item: Y.Item): number | null => {
    for (let { origin } = item; origin; ) {
      const name = nameOf(origin);
      if (name === last) return known;
      const index = writings.findLastIndex((one) => one.name === name);
      if (index >= 0) return Math.max(index + 1, known);
      const before = Y.getItem(ydoc.store, origin);
      if (before.id.client !== item.id.client) return null;
      ({ origin } = before);
    }
    return null;
  };

  /** Takes a change an older guest made of the HTML it had; false where it is
   *  not known which that was. */
  const takeIn = ({ item, page }: Said, update: Uint8Array): boolean => {
    const { client } = item.id;
    const guest = guests.get(client) ?? { doc: new Y.Doc(), writings: 0, last: "" };
    guests.set(client, guest);
    const seen = seenBy(guest, item);
    for (; guest.writings < (seen ?? 0); guest.writings++)
      Y.applyUpdate(guest.doc, writings[guest.writings]?.update ?? NO_UPDATE);
    guest.last = nameOf(item.id);
    const { text } = sharedHtml(guest.doc);
    const before = text.toString();
    Y.applyUpdate(guest.doc, update);
    // What the guest took out and somebody else too is not said again by Yjs.
    const rest = wordSplices(text.toString(), page.html);
    if (seen === null || rest.some(({ ins }) => ins)) return false;
    applyWordDiff(text, text.toString(), page.html);

    const shared = sharedPage(guest.doc);
    const shown = shared.shownAs(entry.collabAdmit({ html: before }));
    const take = (change: Uint8Array) => {
      Y.applyUpdate(ydoc, change, HOST);
    };
    guest.doc.on("update", take);
    guest.doc.transact(() => {
      shared.write(shown, sequenceOf(entry.collabAdmit(page), shown.sequence));
    });
    guest.doc.off("update", take);
    return true;
  };

  const work = () => {
    let isAnswered = true;
    for (const { update, said } of arrived.splice(0)) {
      if (!said) {
        timer ??= setTimeout(writeSoon, BEHIND_MS);
        continue;
      }
      isAnswered = false;
      try {
        if (!takeIn(said, update)) trace("a change of an older guest is not taken");
      } catch (error) {
        console.error("[page] a change of an older guest cannot be taken:", error);
      }
    }
    if (!isAnswered) write();
  };
  const writeSoon = () => {
    work();
    write();
  };
  const onTransaction = (transaction: Y.Transaction) => {
    said = isServing && transaction.origin !== HOST ? saidIn(transaction) : null;
  };
  const onUpdate = (update: Uint8Array, origin: unknown) => {
    if (!isServing || origin === HOST) return;
    arrived.push({ update, said });
    if (arrived.length === 1) queueMicrotask(work);
  };
  const onPresence = () => {
    const isOneThere = [...awareness.getStates()].some(
      ([id, state]) => id !== awareness.clientID && !(NEWER in state),
    );
    if (isOneThere === isServing) return;
    trace("older guests", { isOneThere });
    if (isOneThere) {
      isServing = true;
      write();
    } else leave();
  };
  const leave = () => {
    isServing = false;
    if (timer) clearTimeout(timer);
    timer = null;
    for (const { doc } of guests.values()) doc.destroy();
    guests.clear();
    arrived.length = 0;
    writings.length = 0;
    written = NOTHING;
  };

  ydoc.on("afterTransaction", onTransaction);
  ydoc.on("update", onUpdate);
  awareness.on("change", onPresence);
  onPresence();
  return {
    stop() {
      work();
      ydoc.off("afterTransaction", onTransaction);
      ydoc.off("update", onUpdate);
      awareness.off("change", onPresence);
      leave();
    },
  };
}
