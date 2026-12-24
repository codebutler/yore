import { expect, test } from "bun:test";
import { sampleKeyring } from "./fixtures/keyring-sample.ts";
import { isSealed, opensKeyring, readKeyring } from "./keyring-format.ts";

const read = (bytes: Uint8Array) => {
  const content = readKeyring(bytes);
  if (typeof content === "string") throw new Error(content);
  return content;
};
const bytes = (text: string) => new TextEncoder().encode(text);

test("a whole keyring is read, and its password told from another", async () => {
  const content = read(sampleKeyring());
  expect([content.modified, content.iterations, content.items.length]).toEqual([
    1_700_000_000, 100_000, 1,
  ]);
  expect(isSealed(content)).toBe(true);
  expect(await opensKeyring(content, bytes("test"))).toBe(true);
  expect(await opensKeyring(content, bytes("Test"))).toBe(false);
  const other = read(sampleKeyring("another"));
  expect(await opensKeyring(other, bytes("another"))).toBe(true);
  expect(await opensKeyring(other, bytes("test"))).toBe(false);
});

test("one that is empty, cut off anywhere or ends in zeros is broken", () => {
  const whole = sampleKeyring();
  for (let length = 0; length < whole.length; length++) {
    const cut = whole.subarray(0, length);
    expect([length, readKeyring(cut)]).toEqual([length, "broken"]);
    // As a file is after a power cut: long enough, and not written.
    const padded = Buffer.concat([cut, new Uint8Array(whole.length - length)]);
    if (!padded.equals(whole))
      expect([length, typeof readKeyring(padded)]).toEqual([length, "string"]);
  }
  expect(readKeyring(new TextEncoder().encode("[keyring]\n"))).toBe("broken");
});

test("another version is not called broken", () => {
  const newer = sampleKeyring();
  newer[16] = 2;
  expect(readKeyring(newer)).toBe("unknown");
});

test("one that holds passwords as they are is told from an encrypted one", () => {
  const content = read(sampleKeyring());
  const [item] = content.items;
  if (!item) throw new Error("it holds one");
  const clear = { ...item, values: [bytes("mail")] };
  expect(isSealed({ ...content, items: [item, clear] })).toBe(false);
});
