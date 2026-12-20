import { expect, test } from "bun:test";
import {
  CONTACT_CARD_LIMITS,
  cleanContactCard,
  isContactCard,
  isEmptyContactCard,
  sameContactCard,
  EMPTY_CONTACT_CARD,
} from "./contact-card.ts";

test("cleanContactCard trims, cuts each field to its limit and fills the missing", () => {
  const card = cleanContactCard({ name: "  Ada ", phone: 7, note: "x".repeat(900) });
  expect(card).toEqual({
    name: "Ada",
    phone: "",
    email: "",
    address: "",
    website: "",
    note: "x".repeat(CONTACT_CARD_LIMITS.note),
  });
  expect(cleanContactCard("Ada")).toBeNull();
  expect(cleanContactCard([1])).toBeNull();
});

test("isContactCard refuses extra fields, wrong types and long fields", () => {
  const good = { ...EMPTY_CONTACT_CARD, name: "Ada" };
  expect(isContactCard(good)).toBe(true);
  expect(isContactCard({ ...good, extra: "" })).toBe(false);
  expect(isContactCard({ ...good, phone: 5 })).toBe(false);
  expect(isContactCard({ ...good, name: "n".repeat(81) })).toBe(false);
  const missing: Record<string, string> = { ...good };
  delete missing.note;
  expect(isContactCard(missing)).toBe(false);
});

test("empty and equal cards", () => {
  expect(isEmptyContactCard(EMPTY_CONTACT_CARD)).toBe(true);
  expect(isEmptyContactCard({ ...EMPTY_CONTACT_CARD, website: "yore.computer" })).toBe(false);
  expect(sameContactCard(EMPTY_CONTACT_CARD, { ...EMPTY_CONTACT_CARD })).toBe(true);
  expect(sameContactCard(EMPTY_CONTACT_CARD, { ...EMPTY_CONTACT_CARD, name: "A" })).toBe(false);
  expect(sameContactCard(null, null)).toBe(true);
  expect(sameContactCard(null, EMPTY_CONTACT_CARD)).toBe(false);
});
