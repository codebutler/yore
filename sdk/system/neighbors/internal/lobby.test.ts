import { afterAll, expect, mock, test } from "bun:test";
import type { PeerProof, Standing } from "../../yorenet/internal/peer-proof.ts";
import { FakeRoom } from "../../yorenet/internal/testing/fake-connections.ts";

const KEY = "a".repeat(64);
const keys = new Map<string, string>();
let standing: Standing = "waiting";
let speaks = true;
let waiting: (() => void)[] = [];
const proof: PeerProof = {
  keyOf: (peer) => keys.get(peer) ?? null,
  keys: () => new Map(keys),
  standing: () => standing,
  linkOf: () => 1,
  verdict: () => (speaks ? "failed" : "old"),
  ask: () => {},
  whenProven: () =>
    new Promise((resolve) => {
      waiting.push(() => {
        resolve(null);
      });
    }),
  onChange: () => () => {},
  stop: () => {},
};
const room = Object.assign(new FakeRoom(), { leave: () => {} });
const fabric = { ...(await import("../../yorenet/internal/fabric.ts")) };
const proofs = { ...(await import("../../yorenet/internal/peer-proof.ts")) };
const identity = { ...(await import("../identity.ts")) };
await mock.module("../../yorenet/internal/fabric.ts", () => ({
  ...fabric,
  getTrystero: () => ({ selfId: "me", joinRoom: () => room }),
}));
await mock.module("../../yorenet/internal/peer-proof.ts", () => ({
  ...proofs,
  installPeerProof: () => proof,
}));
await mock.module("../identity.ts", () => ({
  ...identity,
  getIdentity: () => Promise.resolve({ pubkey: "c".repeat(64), hostname: "Me" }),
}));
const lobby = await import("./lobby.ts");
afterAll(() => {
  lobby.stop();
  mock.restore();
});

/** Whether `work` is done by now. */
const isDone = async (work: Promise<void>) => {
  let done = false;
  void work.then(() => (done = true));
  await new Promise((resolve) => setTimeout(resolve, 0));
  return done;
};

test("a key is known once it is proven, and only a proof on its way is waited for", async () => {
  expect(lobby.provenKey("p")).toBeNull();
  await lobby.start();
  expect(lobby.provenKey("p")).toBeNull();
  keys.set("p", KEY);
  expect(lobby.provenKey("p")).toBe(KEY);
  expect(lobby.provenKey(KEY)).toBeNull();

  const early = lobby.whenSettled("p");
  expect(await isDone(early)).toBe(false);
  for (const go of waiting.splice(0)) go();
  expect(await isDone(early)).toBe(true);
  // A Yore from before proofs, and one that has had its time.
  speaks = false;
  expect(await isDone(lobby.whenSettled("p"))).toBe(true);
  speaks = true;
  standing = "failed";
  expect(await isDone(lobby.whenSettled("p"))).toBe(true);
});

test("no crowd waits for a proof that never comes", async () => {
  standing = "waiting";
  waiting = [];
  const crowd = Array.from({ length: 33 }, () => lobby.whenSettled("p"));
  expect(waiting).toHaveLength(32);
  expect(await isDone(crowd[32] ?? Promise.reject(new Error("nobody")))).toBe(true);
  for (const go of waiting) go();
  await Promise.all(crowd);
});
