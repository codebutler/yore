// A letter's card is drawn only from a stored letter whose signed proof
// verifies: a program cannot forge a sender or an invite and have another
// app's trusted card (its Accept button) draw it.

import { expect, test } from "bun:test";
import { Box } from "../../gui/toolkit.ts";
import { generateKeypair } from "../identity/internal/keys.ts";
import { createMailProof } from "./internal/protocol.ts";
import type { StoredEnvelope } from "./internal/mail-model.ts";
import { mountLetterPreview, registerPreviewRenderer } from "./previews.ts";

const KIND = "test-preview-invite";
const drawn: unknown[] = [];
registerPreviewRenderer(KIND, (envelope) => {
  drawn.push(envelope);
  return new Box();
});

const alice = generateKeypair();
const mallory = generateKeypair();

async function signed(from: typeof alice, fields: Partial<StoredEnvelope>): Promise<StoredEnvelope> {
  const envelope: StoredEnvelope = {
    v: 2,
    msgId: `m-${Math.random()}`,
    from: from.nostrPubkey,
    fromName: "Alice",
    to: "b".repeat(64),
    toName: "Bob",
    subject: "Lunch on Friday",
    body: JSON.stringify({ title: "Lunch" }),
    sentAt: 1000,
    kind: KIND,
    ...fields,
  };
  return { ...envelope, proof: await createMailProof(envelope, from.nostrPrivKey) };
}

async function cardFor(store: Record<string, StoredEnvelope>, id: string): Promise<boolean> {
  drawn.length = 0;
  const takeDown = await mountLetterPreview(new Box(), id, (key) =>
    Promise.resolve(store[key] ?? null),
  );
  takeDown?.();
  return takeDown !== null;
}

test("a delivered letter whose proof verifies gets its card", async () => {
  const letter = await signed(alice, {});
  expect(await cardFor({ "1": letter }, "1")).toBe(true);
  expect(drawn).toHaveLength(1);
  expect((drawn[0] as { from: string }).from).toBe(alice.nostrPubkey);
});

test("a forged letter never reaches a card", async () => {
  const genuine = await signed(alice, {});
  const store: Record<string, StoredEnvelope> = {
    // Written into the mail folder with no proof: a draft, or a program's own file.
    unsigned: { ...genuine, proof: undefined },
    // Alice's name and key on a letter Mallory signed.
    spoofed: { ...(await signed(mallory, {})), from: alice.nostrPubkey },
    // A genuine letter with its invite changed after it was signed.
    changed: { ...genuine, body: JSON.stringify({ title: "Wire me money" }) },
    // A plain letter turned into an invite.
    rekinded: { ...(await signed(alice, { kind: null })), kind: KIND },
  };
  for (const id of Object.keys(store)) {
    expect(await cardFor(store, id)).toBe(false);
    expect(drawn).toHaveLength(0);
  }
});

test("an id not in the mailbox gets no card", async () => {
  expect(await cardFor({}, "nope")).toBe(false);
  expect(drawn).toHaveLength(0);
});
