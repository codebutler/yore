import { expect, test } from "bun:test";
import { parseAddressBook, publishedUpdate, type AddressBookCard } from "./model.ts";
import { EMPTY_CONTACT_CARD } from "../../identity/internal/contact-card.ts";

const BUZZ = "a".repeat(64);
const MAIL = "b".repeat(64);

test("stored cards retain optional and unrecognized data", () => {
  const cards = [
    {
      id: "c1",
      title: "Ada",
      body: "Notes",
      pubkey: BUZZ,
      createdAt: 42,
      extra: { retained: true },
    },
  ];
  expect(parseAddressBook(JSON.stringify({ cards }))).toEqual(cards);
});

test("a Buzz key and a Mail key become one YoreNet key, the other kept in the notes", () => {
  const [same] = parseAddressBook(
    JSON.stringify({
      cards: [
        { id: "c", title: "A", body: "", buddiesPubkey: BUZZ.toUpperCase(), mailPubkey: BUZZ },
      ],
    }),
  );
  expect(same).toEqual({ id: "c", title: "A", body: "", pubkey: BUZZ });
  const [mailOnly] = parseAddressBook(
    JSON.stringify({ cards: [{ id: "c", title: "A", body: "", mailPubkey: MAIL }] }),
  );
  expect(mailOnly?.pubkey).toBe(MAIL);
  const [both] = parseAddressBook(
    JSON.stringify({
      cards: [{ id: "c", title: "A", body: "Notes", buddiesPubkey: BUZZ, mailPubkey: MAIL }],
    }),
  );
  expect(both?.pubkey).toBe(BUZZ);
  expect(both?.body).toBe(`Notes\n\nMail key: ${MAIL}`);
  // Not a key: dropped, not linked.
  const [junk] = parseAddressBook(
    JSON.stringify({ cards: [{ id: "c", title: "A", body: "", buddiesPubkey: "AB" }] }),
  );
  expect(junk?.pubkey).toBeUndefined();
});

test("missing or unparsable decks keep the existing empty fallback", () => {
  for (const body of [undefined, "", "{", "null", "42", "[]", "{}", '{"cards":{}}'])
    expect(parseAddressBook(body)).toEqual([]);
});

test("one corrupt card refuses the entire deck before indexing or persistence", () => {
  const good = { id: "c1", title: "Ada", body: "Notes" };
  for (const bad of [
    null,
    "bad",
    {},
    { ...good, id: 42 },
    { ...good, title: null },
    { ...good, body: [] },
    { ...good, buddiesPubkey: 42 },
    { ...good, updatedAt: "later" },
    { ...good, published: "card" },
  ]) {
    expect(() => parseAddressBook(JSON.stringify({ cards: [good, bad] }))).toThrow(
      "Invalid address book card",
    );
  }
});

test("a linked card follows what its person publishes, and its title while it is their name", () => {
  const card: AddressBookCard = { id: "c", title: "ada", body: "met at the fair", pubkey: BUZZ };
  const mine = { ...EMPTY_CONTACT_CARD, name: "Ada Lovelace", phone: "555-0100" };
  const first = publishedUpdate(card, mine, "ada", 10);
  expect(first).toEqual({
    ...card,
    title: "Ada Lovelace",
    published: mine,
    publishedAt: 10,
    updatedAt: 10,
  });
  // Nothing new: nothing to write.
  expect(first && publishedUpdate(first, mine, "ada", 20)).toBeNull();
  // A new phone number; the user renamed the card meanwhile, so the title stays.
  const renamed = { ...(first as AddressBookCard), title: "Countess" };
  const moved = publishedUpdate(renamed, { ...mine, phone: "555-0199" }, "ada", 30);
  expect(moved?.title).toBe("Countess");
  expect(moved?.published?.phone).toBe("555-0199");
  // No My Card: the screen name is their name.
  const bare = publishedUpdate({ ...card, title: "" }, null, "grace", 40);
  expect(bare?.title).toBe("grace");
  expect(bare?.published).toEqual({ ...EMPTY_CONTACT_CARD, name: "grace" });
  expect(publishedUpdate(card, null, "  ", 50)).toBeNull();
});
