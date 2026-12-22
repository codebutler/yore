// A letter's card is drawn only for a letter the mail service itself filed
// (delivered to the user, or sent by them), as it filed it, and it names the
// sender by the key that signed it: a program cannot forge a sender or an
// invite and have another app's trusted card (its Accept button) draw it.

import { expect, test } from "bun:test";
import { Box } from "../../gui/toolkit.ts";
import { generateKeypair } from "../identity/internal/keys.ts";
import { createMailProof } from "./internal/protocol.ts";
import type { LedgerEntry } from "./internal/ledger.ts";
import type { StoredEnvelope } from "./internal/mail-model.ts";
import { mountLetterPreview, registerPreviewRenderer } from "./previews.ts";
import { registerPreviewSource } from "./internal/preview-sources.ts";

const KIND = "test-preview-invite";
const drawn: { from: string; fromName: string }[] = [];
registerPreviewRenderer(KIND, (envelope) => {
  drawn.push(envelope as { from: string; fromName: string });
  return new Box();
});

const me = generateKeypair();
const alice = generateKeypair();
const mallory = generateKeypair();

async function signed(
  from: typeof alice,
  fields: Partial<StoredEnvelope> = {},
): Promise<StoredEnvelope> {
  const envelope: StoredEnvelope = {
    v: 2,
    msgId: `m-${String(Math.random())}`,
    from: from.nostrPubkey,
    fromName: "Alice",
    to: me.nostrPubkey,
    toName: "Me",
    subject: "Lunch on Friday",
    body: JSON.stringify({ title: "Lunch" }),
    sentAt: 1000,
    kind: KIND,
    ...fields,
  };
  return { ...envelope, proof: await createMailProof(envelope, from.nostrPrivKey) };
}

/** A mailbox: its stored letters, and what the service filed. */
interface Mailbox {
  letters: Record<string, StoredEnvelope>;
  filed: Record<string, LedgerEntry>;
}
const filedAs = (role: LedgerEntry["role"], letter: StoredEnvelope): LedgerEntry => ({
  role,
  signature: letter.proof?.signature ?? "",
});

async function cardFor(mailbox: Mailbox, id: string): Promise<boolean> {
  drawn.length = 0;
  const takeDown = await mountLetterPreview(new Box(), id, {
    filed: (key) => mailbox.filed[key] ?? null,
    read: (key) => Promise.resolve(mailbox.letters[key] ?? null),
    me: () => Promise.resolve(me.nostrPubkey),
    nameFor: (pubkey) =>
      Promise.resolve(pubkey === alice.nostrPubkey ? "Alice (address book)" : pubkey.slice(0, 8)),
  });
  takeDown?.();
  return takeDown !== null;
}

test("a letter the service filed gets its card, naming the key that signed it", async () => {
  const letter = await signed(alice, { fromName: "The Boss" });
  expect(
    await cardFor({ letters: { "1": letter }, filed: { "1": filedAs("received", letter) } }, "1"),
  ).toBe(true);
  expect(drawn).toHaveLength(1);
  expect(drawn[0]?.from).toBe(alice.nostrPubkey);
  expect(drawn[0]?.fromName).toBe("Alice (address book)");
});

test("a letter the user sent gets its card", async () => {
  const letter = await signed(me, { to: alice.nostrPubkey });
  expect(
    await cardFor({ letters: { "2": letter }, filed: { "2": filedAs("sent", letter) } }, "2"),
  ).toBe(true);
});

test("a letter signed by a fresh key the service never filed draws no card", async () => {
  // Its proof verifies, but a program wrote it into the mail folder itself.
  const forged = await signed(mallory, { fromName: "Alice" });
  expect(await cardFor({ letters: { "3": forged }, filed: {} }, "3")).toBe(false);
  expect(drawn).toHaveLength(0);
});

test("a filed letter replaced or changed on disk draws no card", async () => {
  const genuine = await signed(alice);
  const other = await signed(mallory);
  const filed = { "4": filedAs("received", genuine) };
  const cases: StoredEnvelope[] = [
    // Another valid letter written over the filed one.
    other,
    // The filed letter with its invite changed.
    { ...genuine, body: JSON.stringify({ title: "Wire me money" }) },
    // The filed letter with its proof stripped.
    { ...genuine, proof: undefined },
  ];
  for (const letter of cases) {
    expect(await cardFor({ letters: { "4": letter }, filed }, "4")).toBe(false);
    expect(drawn).toHaveLength(0);
  }
});

test("a received letter not to the user, or a sent one not from them, draws no card", async () => {
  const toSomeoneElse = await signed(alice, { to: mallory.nostrPubkey });
  expect(
    await cardFor(
      { letters: { "5": toSomeoneElse }, filed: { "5": filedAs("received", toSomeoneElse) } },
      "5",
    ),
  ).toBe(false);
  const notMine = await signed(alice, { to: alice.nostrPubkey });
  expect(
    await cardFor({ letters: { "6": notMine }, filed: { "6": filedAs("sent", notMine) } }, "6"),
  ).toBe(false);
  expect(drawn).toHaveLength(0);
});

test("an id not in the mailbox gets no card", async () => {
  expect(await cardFor({ letters: {}, filed: {} }, "nope")).toBe(false);
});

test("a kind with a registered source loads it with its first letter, once", async () => {
  const kind = "test-preview-sourced";
  let loads = 0;
  registerPreviewSource([kind], () => {
    loads++;
    registerPreviewRenderer(kind, () => new Box());
    return Promise.resolve();
  });
  for (const id of ["s1", "s2"]) {
    const letter = await signed(alice, { kind });
    expect(
      await cardFor(
        { letters: { [id]: letter }, filed: { [id]: filedAs("received", letter) } },
        id,
      ),
    ).toBe(true);
  }
  expect(loads).toBe(1);
});

test("a source that fails is tried again with the next letter", async () => {
  const kind = "test-preview-retried";
  let loads = 0;
  registerPreviewSource([kind], () => {
    loads++;
    if (loads === 1) return Promise.reject(new Error("offline"));
    registerPreviewRenderer(kind, () => new Box());
    return Promise.resolve();
  });
  const letter = await signed(alice, { kind });
  const mailbox = { letters: { r: letter }, filed: { r: filedAs("received", letter) } };
  expect(String(await cardFor(mailbox, "r").catch((e: unknown) => e))).toContain("offline");
  expect(await cardFor(mailbox, "r")).toBe(true);
  expect(loads).toBe(2);
});
