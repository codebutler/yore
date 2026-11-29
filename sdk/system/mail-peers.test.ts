// Mail.addPeer remembers a new address and never renames a known one.

import { expect, test } from "bun:test";
import { addPeer, peers, send } from "./mail.ts";

test("addPeer adds a new address and leaves a known one's name alone", () => {
  const pubkey = "ab".repeat(32);
  expect(addPeer(pubkey, "Ada")).toEqual({ pubkey, screenName: "Ada", lastSeen: 0 });
  expect(addPeer(pubkey, "Mallory")).toEqual({ pubkey, screenName: "Ada", lastSeen: 0 });
  expect(peers().find((p) => p.pubkey === pubkey)?.screenName).toBe("Ada");
});

test("send rejects a program-chosen message id that cannot be acknowledged", async () => {
  {
    expect(
      send({ to: "ab".repeat(32), msgId: "x".repeat(129), subject: "Never queued" }),
    ).rejects.toThrow("`msgId` must be at most 128 characters");
    await Promise.resolve();
  }
});
