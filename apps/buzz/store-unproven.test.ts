// Where a message goes when the computer that goes by a buddy's name has not
// proven to be theirs: it waits, unless the user has said to send it.

import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import * as chatStore from "../../sdk/net/chat/store.ts";
import * as lobby from "../../sdk/net/chat/lobby.ts";
import * as presence from "../../sdk/system/presence.ts";
import * as identity from "../../sdk/system/identity.ts";
import * as protocol from "../../sdk/net/chat/protocol.ts";
import * as imProof from "../../sdk/system/chat-proof.ts";
import type { SignedProof } from "../../sdk/system/proof.ts";
import type { RosterRec } from "./store.ts";

const invited: unknown[] = [];
interface Kept {
  msgId: string;
  direction: string;
  ts: number;
  state?: string;
}
let kept: Kept[] = [];
let buddy: {
  pubkey: string;
  peerId: string;
  proven: boolean;
  unproven: string;
  ecdhPubkey?: string;
} | null = null;
/** What settles while a message waits for the proof. */
let settle = () => {};
let encrypted = () => {};
/** The connection every peer id stands for. */
let link = 1;
let sent: { to: unknown; evenUnproven: boolean | undefined }[] = [];
const signed = {} as SignedProof;

await mock.module("../../sdk/system/identity.ts", () => ({
  ...identity,
  currentIdentity: () => ({ pubkey: "me", screenName: "Me" }),
}));
await mock.module("../../sdk/system/presence.ts", () => ({
  ...presence,
  getStatus: () => "available",
  getRoster: () => (buddy ? [buddy] : []),
  getByPubkey: () => buddy,
  findPeerByPubkey: () => buddy?.peerId ?? null,
  whenProven: () => {
    settle();
    return Promise.resolve(buddy?.proven ?? false);
  },
}));
await mock.module("../../sdk/net/chat/lobby.ts", () => ({
  ...lobby,
  selfPeerId: () => "self",
  lobbyLinkOf: () => link,
  getLobbyActions: () => ({
    sendIm: (_: unknown, to: unknown, options?: { evenUnproven?: boolean }) => {
      sent.push({ to, evenUnproven: options?.evenUnproven });
      return Promise.resolve();
    },
    sendInvite: (_: unknown, to: unknown) => {
      invited.push(to);
      return Promise.resolve();
    },
  }),
}));
await mock.module("../../sdk/net/chat/protocol.ts", () => ({
  ...protocol,
  signAsMe: () => Promise.resolve("sig"),
  encryptForPeerAsMe: (inner: unknown) => {
    encrypted();
    return Promise.resolve(inner);
  },
}));
await mock.module("../../sdk/system/chat-proof.ts", () => ({
  ...imProof,
  createImProof: () => Promise.resolve(signed),
  refreshedImProof: () => Promise.resolve(signed),
}));
await mock.module("../../sdk/net/chat/store.ts", () => ({
  ...chatStore,
  addMessage: (_: string, ts: number, message: Omit<Kept, "ts">) => {
    kept.push({ ...message, ts });
    return Promise.resolve();
  },
  updateMessage: (_: string, ts: number, change: Partial<Kept>) => {
    kept = kept.map((m) => (m.ts === ts ? { ...m, ...change } : m));
    return Promise.resolve();
  },
  messagesFor: () => Promise.resolve(kept),
}));
const { createBuzzStore } = await import("./store.ts");

afterAll(() => {
  mock.restore();
});
beforeEach(() => {
  kept = [];
  sent = [];
  settle = () => {};
  encrypted = () => {};
  invited.length = 0;
  buddy = { pubkey: "alice", peerId: "peer-1", proven: false, unproven: "Unverified" };
});

test("a message to an unproven computer waits, and goes once it is proven", async () => {
  const asked: RosterRec[] = [];
  const store = createBuzzStore({
    sendUnproven: (who) => {
      asked.push(who);
      return Promise.resolve(false);
    },
  });
  await store.sendIm("alice", "hello", undefined);
  expect(asked.map(({ peerId }) => peerId)).toEqual(["peer-1"]);
  expect(sent).toEqual([]);
  expect(kept.map(({ state }) => state)).toEqual(["pending"]);
  await store.flushPendingFor("alice");
  expect(sent).toEqual([]);
  if (buddy) buddy.proven = true;
  await store.flushPendingFor("alice");
  expect(sent).toEqual([{ to: "peer-1", evenUnproven: false }]);
});

test("the user's yes is for that one computer", async () => {
  let asked = 0;
  const store = createBuzzStore({
    sendUnproven: () => {
      asked++;
      return Promise.resolve(true);
    },
  });
  await store.sendIm("alice", "one", undefined);
  await store.sendIm("alice", "two", undefined);
  expect(asked).toBe(1);
  expect(sent.map(({ evenUnproven }) => evenUnproven)).toEqual([true, true]);
  // Somebody else comes in under the same peer id.
  link = 2;
  await store.sendIm("alice", "three", undefined);
  expect(asked).toBe(2);
  if (buddy) buddy.peerId = "peer-2";
  link = 3;
  await store.sendIm("alice", "four", undefined);
  expect(asked).toBe(3);
  expect(sent.at(-1)?.to).toBe("peer-2");
});

test("a message goes to the computer that has proven itself while it waited", async () => {
  const store = createBuzzStore();
  settle = () => {
    buddy = { pubkey: "alice", peerId: "peer-2", proven: true, unproven: "" };
  };
  await store.sendIm("alice", "hello", undefined);
  expect(sent).toEqual([{ to: "peer-2", evenUnproven: false }]);
});

test("an invitation to a room waits for the proof as a message does", async () => {
  let answer = false;
  let asking = () => {};
  const store = createBuzzStore({
    sendUnproven: () => {
      asking();
      return Promise.resolve(answer);
    },
  });
  const invite = () => store.inviteToRoom("alice", { slug: "den", password: "pw" });
  const peer = (peerId: string, proven: boolean) => {
    buddy = { pubkey: "alice", peerId, proven, unproven: "", ecdhPubkey: "k" };
  };
  peer("peer-1", false);
  expect([await invite(), invited]).toEqual(["declined", []]);
  settle = () => {
    peer("peer-2", true);
  };
  expect([await invite(), invited]).toEqual(["sent", ["peer-2"]]);
  // The user's yes is for one connection, also while the invitation is made.
  settle = () => {};
  link = 7;
  peer("peer-3", false);
  answer = true;
  encrypted = () => {
    link = 8;
  };
  expect([await invite(), invited]).toEqual(["unreachable", ["peer-2"]]);
  // Nor does a yes end without a word when the connection changed meanwhile.
  peer("peer-4", false);
  asking = () => {
    link = 9;
  };
  expect([await invite(), invited]).toEqual(["unreachable", ["peer-2"]]);
  buddy = null;
  expect(await invite()).toBe("unreachable");
});
