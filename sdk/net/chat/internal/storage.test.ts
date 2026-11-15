import { afterEach, beforeEach, expect, test } from "bun:test";
import { bindServiceStorageHost } from "../../../platform/service-storage-host.ts";
import { createTestServiceStorage } from "../../../platform/service-storage-test-fixture.ts";
import {
  addMessage,
  allBuddies,
  getMessage,
  messagesFor,
  pruneMessages,
  recordWarning,
  setBuddy,
  updateMessage,
  warningsFor,
} from "./storage.ts";

let release = () => {};
beforeEach(() => {
  release = bindServiceStorageHost(createTestServiceStorage());
});
afterEach(() => {
  release();
});

const body = { text: "hi" } as never;
const line = (msgId: string) => ({ msgId, direction: "in", fromPubkey: "p", body });

test("a scope's messages come back oldest first, from sinceTs, the newest `limit`", async () => {
  for (const ts of [30, 10, 20, 40]) await addMessage("room:a", ts, line(`m${String(ts)}`));
  await addMessage("room:ab", 15, line("other"));
  expect((await messagesFor("room:a")).map((m) => m.ts)).toEqual([10, 20, 30, 40]);
  expect((await messagesFor("room:a", { sinceTs: 20 })).map((m) => m.ts)).toEqual([20, 30, 40]);
  expect((await messagesFor("room:a", { limit: 2 })).map((m) => m.ts)).toEqual([30, 40]);
  await updateMessage("room:a", 20, { state: "read" });
  expect((await getMessage("room:a", 20))?.state).toBe("read");
  await pruneMessages("room:a", 2);
  expect((await messagesFor("room:a")).map((m) => m.ts)).toEqual([30, 40]);
  expect((await messagesFor("room:ab")).length).toBe(1);
});

test("buddies carry their pubkey; warnings are found by target", async () => {
  await setBuddy("pk1", { screenName: "Ada", addedTs: 1, notes: "", blocked: false });
  expect(await allBuddies()).toEqual([
    { pubkey: "pk1", screenName: "Ada", addedTs: 1, notes: "", blocked: false },
  ]);
  await recordWarning("t1", "s1", 5);
  await recordWarning("t1", "s2", 6);
  await recordWarning("t10", "s1", 7);
  expect(await warningsFor("t1")).toEqual([
    { target: "t1", signer: "s1", ts: 5 },
    { target: "t1", signer: "s2", ts: 6 },
  ]);
});

test("a peer's unusable ts is ignored, not thrown; a fractional or negative one still stores", async () => {
  await addMessage("room:z", Number.NaN, line("nan"));
  await addMessage("room:z", Number.POSITIVE_INFINITY, line("inf"));
  await addMessage("room:z", -5, line("neg"));
  await addMessage("room:z", 12.7, line("frac"));
  await recordWarning("t2", "s", Number.NaN);
  expect((await messagesFor("room:z", { sinceTs: -10 })).map((m) => m.msgId)).toEqual([
    "neg",
    "frac",
  ]);
  expect((await getMessage("room:z", 12.7))?.msgId).toBe("frac");
  expect(await getMessage("room:z", Number.NaN)).toBeUndefined();
  expect(await warningsFor("t2")).toEqual([]);
});
