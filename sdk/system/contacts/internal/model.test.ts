import { expect, test } from "bun:test";
import { parseAddressBook } from "./model.ts";

test("stored cards retain optional and unrecognized data", () => {
  const cards = [
    {
      id: "c1",
      title: "Ada",
      body: "Notes",
      buddiesPubkey: "AB",
      mailPubkey: "CD",
      createdAt: 42,
      extra: { retained: true },
    },
  ];
  expect(parseAddressBook(JSON.stringify({ cards }))).toEqual(cards);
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
  ]) {
    expect(() => parseAddressBook(JSON.stringify({ cards: [good, bad] }))).toThrow(
      "Invalid address book card",
    );
  }
});
