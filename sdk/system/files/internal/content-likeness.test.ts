import { expect, test } from "bun:test";
import { sameDocument } from "./content-likeness.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const page = (seed: string, lines: number) =>
  Array.from({ length: lines }, (_, i) => `${seed} line ${String(i * 7919)} of ${seed}`).join("\n");

test("an edited text is the same document; another text is not", () => {
  const letter = page("letter", 40);
  expect(sameDocument(bytes(letter), bytes(`${letter}\nand a last line`))).toBe(true);
  expect(sameDocument(bytes(letter), bytes(letter.replace("line 7919", "row")))).toBe(true);
  expect(sameDocument(bytes(letter), bytes(page("budget", 40)))).toBe(false);
});

test("a document of which little is left is in doubt, and so is an empty one", () => {
  const letter = page("letter", 40);
  expect(sameDocument(bytes(letter), bytes(letter.slice(0, letter.length / 4)))).toBe(false);
  expect(sameDocument(bytes(""), bytes(""))).toBe(false);
  expect(sameDocument(bytes("short"), bytes("short"))).toBe(true);
  expect(sameDocument(bytes("short"), bytes("other"))).toBe(false);
});

test("long ones are told by a part of them", () => {
  const noise = crypto.getRandomValues(new Uint8Array(65_536));
  const long = new Uint8Array(4 * noise.length);
  for (let i = 0; i < 4; i++) long.set(crypto.getRandomValues(new Uint8Array(65_536)), i * 65_536);
  const edited = new Uint8Array(long);
  edited.set(noise, 65_536);
  expect(sameDocument(long, edited)).toBe(true);
  expect(
    sameDocument(
      long,
      new Uint8Array(long.length).map((_, i) => i * 31),
    ),
  ).toBe(false);
});
