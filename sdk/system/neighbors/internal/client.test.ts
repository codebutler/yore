// Whose answer about a computer's files is taken: that of the connection it was
// asked over, for as long as it is proven to be that computer's.

import { afterAll, expect, mock, test } from "bun:test";
import { PROTOCOL_VERSION } from "./protocol.ts";

const ALICE = "a".repeat(64);
const MALLORY = "b".repeat(64);
const proven = new Map([
  ["alice", ALICE],
  ["mallory", MALLORY],
]);
let answer: (payload: unknown, peerId: string) => void = () => {};
const asked: { reqId: unknown; to: unknown }[] = [];
await mock.module("./lobby.ts", () => ({
  getActions: () => ({
    recvResp: (fn: typeof answer) => void (answer = fn),
    recvEvt() {},
    sendReq: (payload: { reqId: unknown }, to: unknown) =>
      void asked.push({ reqId: payload.reqId, to }),
  }),
  findByPeerId: (peerId: string) => {
    const pubkey = proven.get(peerId);
    return pubkey ? { peerId, pubkey, hostname: peerId } : null;
  },
  findPeerByPubkey: (pubkey: string) => [...proven].find(([, key]) => key === pubkey)?.[0] ?? null,
  getRoster: () => [],
}));
const client = await import("./client.ts");
client.start();
afterAll(() => {
  client.stop();
  mock.restore();
});

async function ask(path: string) {
  let files: unknown = "waiting";
  const listing = client.list(ALICE, path).then(
    (list) => void (files = (list as { name: string }[]).map(({ name }) => name)),
    (error: unknown) => void (files = (error as { code?: string }).code),
  );
  while (asked.length === 0) await Bun.sleep(1);
  const { reqId, to } = asked.splice(0)[0] ?? {};
  return {
    to,
    listing,
    files: () => files,
    from: async (peerId: string, name: string) => {
      answer({ v: PROTOCOL_VERSION, reqId, ok: true, data: [{ name, type: "file" }] }, peerId);
      await Bun.sleep(1);
    },
  };
}

test("only the computer that was asked answers", async () => {
  const request = await ask("/Shared");
  expect(request.to).toBe("alice");
  await request.from("mallory", "theirs.txt");
  expect(request.files()).toBe("waiting");
  await request.from("alice", "hers.txt");
  await request.listing;
  expect(request.files()).toEqual(["hers.txt"]);
});

test("it is not that computer any more once its proof has ended", async () => {
  const request = await ask("/Music");
  proven.set("alice", MALLORY);
  await request.from("alice", "theirs.txt");
  expect(request.files()).toBe("waiting");
  // Proven again in time, it answers as before.
  proven.set("alice", ALICE);
  await request.from("alice", "hers.txt");
  await request.listing;
  expect(request.files()).toEqual(["hers.txt"]);
});

test("a key nobody has proven is not asked at all", async () => {
  proven.delete("alice");
  expect(await client.list(ALICE, "/Pictures").catch((error: unknown) => error)).toMatchObject({
    code: "EOFFLINE",
  });
  expect(asked).toEqual([]);
});
