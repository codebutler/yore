// The sign of life of a file that is sent in pieces, at the peer that gets it.

import { afterAll, expect, jest, mock, test } from "bun:test";
import { PROTOCOL_VERSION } from "./protocol.ts";

const PEER = "a".repeat(64);
let answer: (payload: unknown, peerId: string) => void = () => {};
interface Asked {
  reqId: unknown;
  payload: { at: number; bytes: string };
}
const asked: Asked[] = [];
await mock.module("./lobby.ts", () => ({
  getActions: () => ({
    recvResp: (fn: typeof answer) => void (answer = fn),
    recvEvt() {},
    sendReq: (request: Asked) => void asked.push(request),
  }),
  findPeerByPubkey: () => "peer",
  provenKey: () => null,
  findByPeerId: () => ({ peerId: "peer", pubkey: PEER, hostname: "PEER" }),
  getRoster: () => [{ peerId: "peer", pubkey: PEER, hostname: "PEER" }],
}));
const client = await import("./client.ts");
client.start();
afterAll(() => {
  jest.useRealTimers();
  client.stop();
  mock.restore();
});

const settle = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
};
/** The next request, and its answer. */
async function next(): Promise<{ at: number; ok: (at: number) => Promise<void> }> {
  await settle();
  const request = asked.shift();
  if (!request) throw new Error("nothing was asked");
  return {
    at: request.payload.at,
    async ok(at) {
      answer({ v: PROTOCOL_VERSION, reqId: request.reqId, ok: true, data: { at } }, "peer");
      await settle();
    },
  };
}

test("a sign of life that is answered late says no old place during the next piece", async () => {
  jest.useFakeTimers();
  const begun = client.openPut(PEER, "/Shared/a", { type: "file", size: null });
  await (await next()).ok(0);
  const put = await begun;
  if (!put) throw new Error("not begun");
  jest.advanceTimersByTime(20_000);
  const alive = await next();
  expect(alive.at).toBe(0);
  const sent = put.piece(0, new Uint8Array(1000));
  const piece = await next();
  await alive.ok(0);
  // The piece takes long: nothing is said about where it began meanwhile.
  jest.advanceTimersByTime(30_000);
  await settle();
  expect(asked).toEqual([]);
  await piece.ok(1000);
  await sent;
  jest.advanceTimersByTime(20_000);
  expect((await next()).at).toBe(1000);
});
