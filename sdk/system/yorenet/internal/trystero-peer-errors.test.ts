import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { createSignalHandler } from "../../../../node_modules/@trystero-p2p/core/dist/signal-handler.mjs";

function offerContext(initPeer: () => unknown, errors: Array<{ error: string }>) {
  return {
    appId: "test",
    roomId: "room",
    config: {},
    peerStates: {},
    rootTopicP: Promise.resolve("root"),
    selfTopicP: Promise.resolve("self"),
    sharedPeers: { get: () => undefined },
    reusePeer: () => false,
    isLeaving: () => false,
    initPeer,
    toPlain: () => {
      return fixturePromise(() => {
        throw new Error("wrong password");
      });
    },
    onJoinError: (error: { error: string }) => errors.push(error),
  };
}

async function deliverOffer(ctx: ReturnType<typeof offerContext>) {
  await createSignalHandler(ctx)(0)("root", { peerId: "remote", offer: "ciphertext" }, () => {});
}

test("failed offer decryption closes the allocated peer", async () => {
  const errors: Array<{ error: string }> = [];
  let destroyed = false;
  const peer = {
    setHandlers: () => {},
    destroy: () => {
      destroyed = true;
    },
  };
  const ctx = offerContext(() => peer, errors);

  await deliverOffer(ctx);

  expect(destroyed).toBe(true);
  expect(ctx.peerStates.remote.answeringPeer).toBeNull();
  expect(errors).toHaveLength(1);
});

test("peer allocation limit reports a join error without rejecting signaling", async () => {
  const errors: Array<{ error: string }> = [];
  const ctx = offerContext(() => {
    throw new DOMException("Cannot create so many PeerConnections", "UnknownError");
  }, errors);

  await deliverOffer(ctx);

  expect(ctx.peerStates.remote.answeringPeer).toBeNull();
  expect(errors[0].error).toContain("Cannot create so many PeerConnections");
});
