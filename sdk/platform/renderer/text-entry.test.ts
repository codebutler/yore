import { expect, test } from "bun:test";
import {
  packTextEntry,
  PROSE_TEXT_ENTRY,
  SECRET_TEXT_ENTRY,
  textEntryForControl,
  VERBATIM_TEXT_ENTRY,
} from "./text-entry.ts";

test("a field declares prose unless it says otherwise; a password is a secret", () => {
  expect(textEntryForControl({})).toEqual(PROSE_TEXT_ENTRY);
  expect(
    textEntryForControl({ autocorrect: false, autocapitalize: "none", spellcheck: false }),
  ).toEqual(VERBATIM_TEXT_ENTRY);
  expect(textEntryForControl({ inputType: "password", autocorrect: true })).toEqual(
    SECRET_TEXT_ENTRY,
  );
});

test("the native word: prose is the plain enabled bit a host always sent", () => {
  expect(packTextEntry(PROSE_TEXT_ENTRY)).toBe(1);
  expect(packTextEntry(VERBATIM_TEXT_ENTRY)).toBe(1 | 2 | (1 << 2));
  expect(packTextEntry(SECRET_TEXT_ENTRY)).toBe(1 | 2 | (1 << 2) | 16);
  expect(packTextEntry({ ...PROSE_TEXT_ENTRY, autocapitalize: "characters" })).toBe(1 | (3 << 2));
});
