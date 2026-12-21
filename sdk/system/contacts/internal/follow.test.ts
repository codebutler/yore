// followPresence over a fake roster and an in-memory address book that runs
// the real publishedUpdate rule: what a hello with a card, an empty card and
// no card does to a linked card.
import { expect, test } from "bun:test";
import { followPresence, type FollowDeps, type SeenPerson } from "./follow.ts";
import { applyUpdate, publishedUpdate, type AddressBookCard } from "./model.ts";
import { EMPTY_CONTACT_CARD, type ContactCard } from "../../identity/internal/contact-card.ts";

const GRACE = "c".repeat(64);
const card = (fields: Partial<ContactCard>): ContactCard => ({ ...EMPTY_CONTACT_CARD, ...fields });

function world() {
  let roster: SeenPerson[] = [];
  let book: AddressBookCard[] = [];
  const rosterFns = new Set<() => void>();
  const cardFns = new Set<() => void>();
  const deps: FollowDeps = {
    roster: {
      get: () => roster,
      on: (fn) => (rosterFns.add(fn), () => void rosterFns.delete(fn)),
    },
    cards: { on: (fn) => (cardFns.add(fn), () => void cardFns.delete(fn)) },
    load: () => Promise.resolve(book),
    findByPubkey: (pubkey) => book.find((c) => c.pubkey === pubkey) ?? null,
    notePublished: (pubkey, published, screenName) => {
      const prev = book.find((c) => c.pubkey === pubkey);
      const next = prev ? publishedUpdate(prev, published, screenName, 1) : null;
      if (!prev || !next) return Promise.resolve(false);
      book = book.map((c) => (c.id === prev.id ? next : c));
      for (const fn of cardFns) fn();
      return Promise.resolve(true);
    },
  };
  return {
    deps,
    book: () => book,
    file(title: string, pubkey?: string) {
      book = [...book, applyUpdate(null, { title, ...(pubkey ? { pubkey } : {}) }, 0)];
      for (const fn of cardFns) fn();
    },
    see(people: SeenPerson[]) {
      roster = people;
      for (const fn of rosterFns) fn();
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a linked card follows its person's card, and keeps it when a hello says nothing", async () => {
  const w = world();
  w.file("grace", GRACE);
  const stop = followPresence(w.deps);
  w.see([
    { pubkey: GRACE, screenName: "grace", card: card({ name: "Grace Hopper", phone: "555-0144" }) },
  ]);
  await settle();
  expect(w.book()[0]?.title).toBe("Grace Hopper");
  expect(w.book()[0]?.published?.phone).toBe("555-0144");
  // Invisible, or a desktop from before My Cards: no card, no news.
  w.see([{ pubkey: GRACE, screenName: "grace", card: null }]);
  await settle();
  expect(w.book()[0]?.published?.phone).toBe("555-0144");
  // An empty card: they cleared it.
  w.see([{ pubkey: GRACE, screenName: "grace", card: EMPTY_CONTACT_CARD }]);
  await settle();
  expect(w.book()[0]?.published?.phone).toBe("");
  expect(w.book()[0]?.published?.name).toBe("grace");
  stop();
});

test("a card linked to someone already online catches up at once", async () => {
  const w = world();
  const stop = followPresence(w.deps);
  w.see([
    { pubkey: GRACE, screenName: "grace", card: card({ name: "Grace Hopper", email: "g@navy" }) },
  ]);
  await settle();
  w.file("", GRACE);
  await settle();
  expect(w.book()[0]?.published?.email).toBe("g@navy");
  expect(w.book()[0]?.title).toBe("Grace Hopper");
  stop();
});

test("a person nobody links is left alone, and a stopped follower hears nothing", async () => {
  const w = world();
  w.file("Ada");
  const stop = followPresence(w.deps);
  w.see([{ pubkey: GRACE, screenName: "grace", card: card({ name: "Grace Hopper" }) }]);
  await settle();
  expect(w.book()[0]?.published).toBeUndefined();
  stop();
  w.file("grace", GRACE);
  await settle();
  expect(w.book()[1]?.published).toBeUndefined();
});
