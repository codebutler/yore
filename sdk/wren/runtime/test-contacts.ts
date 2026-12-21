// An in-memory address book for tests: the cards a program reads and changes
// through Contacts, with no VFS file and no presence. Its cards are a cell of
// its own, so Contacts.cards and onCardsChange behave as on a desktop while
// the desktop's real address book (the page's bus property and its file) is
// never touched: a test run inside Wrench must not change the user's cards.
// A test plays a linked person publishing their My Card with `publish`,
// which runs the same rule the desktop's presence follower does. Not
// imported by app code.

import { stub } from "../bindings/define.ts";
import { compact, nul } from "../bindings/marshal.ts";
import { Contacts } from "../generated/system/contacts/Contacts.ts";
import {
  applyUpdate,
  isKey,
  normalizeKey,
  publishedUpdate,
  type AddressBookCard,
  type ContactUpdate,
} from "../../system/contacts/internal/model.ts";
import type { ContactCard } from "../../system/identity/internal/contact-card.ts";

/** One fake address book. */
export interface TestContacts {
  /** Every card, in the order they were added. */
  cards(): readonly AddressBookCard[];
  /** Adds or changes a card, as the program's Contacts.upsert does. */
  upsert(update: ContactUpdate): AddressBookCard;
  /** The person behind `pubkey` publishes `card` under `screenName`: the
   *  card linked to them follows, as presence does on a desktop. False when
   *  no card is linked to them or nothing changed. */
  publish(pubkey: string, card: ContactCard | null, screenName: string): boolean;
  readonly binding: ReturnType<typeof stub<typeof Contacts>>;
  /** Empty, with no one listening (between tests). */
  reset(): void;
}

const copy = (c: AddressBookCard): AddressBookCard => ({
  ...c,
  ...(c.published ? { published: { ...c.published } } : {}),
});

/** `now` reads the test's clock, so a card's times are the fake clock's. */
export function createTestContacts(now: () => number = () => Date.now()): TestContacts {
  let list: AddressBookCard[] = [];
  const handlers = new Set<(next: AddressBookCard[], previous: AddressBookCard[]) => void>();
  const set = (next: AddressBookCard[]) => {
    const previous = list;
    list = next;
    for (const fn of handlers) fn(next, previous);
  };
  const find = (id: string) => list.find((c) => c.id === id) ?? null;

  const state: TestContacts = {
    cards: () => list.map(copy),
    upsert(update) {
      const prev = update.id ? find(update.id) : null;
      const next = applyUpdate(prev, update, now());
      set(prev ? list.map((c) => (c.id === prev.id ? next : c)) : [...list, next]);
      return copy(next);
    },
    publish(pubkey, card, screenName) {
      const key = normalizeKey(pubkey);
      const prev = list.find((c) => c.pubkey === key);
      if (!prev) return false;
      const next = publishedUpdate(prev, card, screenName, now());
      if (!next) return false;
      set(list.map((c) => (c.id === prev.id ? next : c)));
      return true;
    },
    reset() {
      list = [];
      handlers.clear();
    },
    binding: stub(Contacts, {
      load: () => state.cards() as AddressBookCard[],
      getAll: () => state.cards() as AddressBookCard[],
      upsert: ({ update }) => state.upsert(compact(update)),
      remove: ({ cardId }) => {
        if (find(cardId)) set(list.filter((c) => c.id !== cardId));
      },
      findById: ({ id }) => {
        const c = find(id);
        return c ? copy(c) : null;
      },
      findByPubkey: ({ pubkey }) => {
        const key = normalizeKey(pubkey);
        const c = list.find((x) => x.pubkey === key);
        return c ? copy(c) : null;
      },
      isKey: ({ hex }) => isKey(hex),
      normalizeKey: ({ raw }) => normalizeKey(raw),
      onCardsChange: (a, cx) => {
        const fn = (next: AddressBookCard[], previous: AddressBookCard[]) => {
          a.fn({ e: { value: next.map(copy), previous: nul(previous.map(copy)) } });
        };
        handlers.add(fn);
        cx.signal.addEventListener(
          "abort",
          () => {
            handlers.delete(fn);
            a.fn.release();
          },
          { once: true },
        );
      },
      props: { cards: { get: () => state.cards() as AddressBookCard[] } },
    }),
  };
  return state;
}
