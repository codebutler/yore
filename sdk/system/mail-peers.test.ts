// Mail.addPeer remembers a new address and never renames a known one.

import { expect, test } from "bun:test";
import { addPeer, peers } from "./mail.ts";

test("addPeer adds a new address and leaves a known one's name alone", () => {
  const pubkey = "ab".repeat(32);
  expect(addPeer(pubkey, "Ada")).toEqual({ pubkey, screenName: "Ada", lastSeen: 0 });
  expect(addPeer(pubkey, "Mallory")).toEqual({ pubkey, screenName: "Ada", lastSeen: 0 });
  expect(peers().find((p) => p.pubkey === pubkey)?.screenName).toBe("Ada");
});
