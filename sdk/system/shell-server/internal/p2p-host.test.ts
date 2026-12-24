// Whom a remote shell is opened for: the user is asked about a caller only once it
// has proven the key it signed with, and the shell is that computer's alone.

import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { bytesToHex } from "../../../std/hex.ts";
import { required } from "../../../std/testing/required.ts";
import * as keysModule from "../../identity/internal/keys.ts";
import * as signatures from "../../identity/internal/system-signature.ts";
import { UNPROVEN } from "../../yorenet/internal/peer-proof.ts";
import type { ShellActions } from "./lobby.ts";
import {
  OFFER_TAG,
  offerFields,
  PROTOCOL_VERSION,
  type DataMeta,
  type DecidePayload,
  type OfferPayload,
} from "./protocol.ts";
import type { ByteSurface } from "./types.ts";

const { generateKeypair, signBytes } = keysModule;
const user = generateKeypair();
const alice = generateKeypair();
const mallory = generateKeypair();
/** peer id → the key it has proven, or "old" or "failed" */
let proven: Map<string, string>;
let asked: string[];
let answer: (signal?: AbortSignal) => Promise<"allow" | "deny">;
let decisions: { to: unknown; decision: DecidePayload }[];
let output: unknown[];
let hungUp: unknown[];
let ended: ByteSurface[];
let shell: ByteSurface | null;
let serving = true;
/** What happens while a shell is opened. */
let opening: () => void;
let offer: (payload: OfferPayload, peerId: string) => void = () => {};
let data: (bytes: Uint8Array, peerId: string, meta: DataMeta) => void = () => {};

const actions = {
  recvOffer: (fn: typeof offer) => void (offer = fn),
  recvDecide() {},
  recvData: (fn: typeof data) => void (data = fn),
  recvResize() {},
  recvHangup() {},
  sendDecide: (decision: DecidePayload, to: unknown) => void decisions.push({ to, decision }),
  sendData: (bytes: Uint8Array, to: unknown) =>
    void output.push([new TextDecoder().decode(bytes), to]),
  sendHangup: ({ sid }: { sid: string }, to: unknown) => void hungUp.push([sid, to]),
} as unknown as ShellActions;
const isKey = (peerId: string, pubkey: string) => proven.get(peerId) === pubkey;

await mock.module("./lobby.ts", () => ({
  getActions: () => actions,
  isProven: isKey,
  provenKey: (peerId: string) => {
    const is = proven.get(peerId) ?? "failed";
    return Promise.resolve(is === "old" || is === "failed" ? { why: is } : { key: is });
  },
}));
await mock.module("../../yorenet/internal/fabric.ts", () => ({
  SELF: Symbol("self"),
  getTrystero: () => ({ selfId: "host" }),
}));
await mock.module("./sessions.ts", () => ({
  acceptConnection: ({ surface }: { surface: ByteSurface }) => {
    opening();
    shell = surface;
    surface.onClose(() => ended.push(surface));
    return Promise.resolve();
  },
}));
await mock.module("../config.ts", () => ({ getServingEnabledSync: () => serving }));
// The host signs its answers with the user's key, which is not what is tested here.
await mock.module("../../identity/internal/keys.ts", () => ({
  ...keysModule,
  loadOrCreate: () => Promise.resolve(user),
}));
await mock.module("../../identity/internal/system-signature.ts", () => ({
  ...signatures,
  signSystem: () => Promise.resolve("0".repeat(128)),
}));
const { wireP2pRecv, hangUpUnproven, hostAsking } = await import("./p2p-wire.ts");
const host = await import("./p2p-host.ts");

wireP2pRecv(actions, isKey);
const start = () => {
  host.start(({ pubkey, signal }) => {
    asked.push(pubkey);
    return answer(signal);
  });
};
start();
afterAll(() => {
  host.stop();
  mock.restore();
});

beforeEach(() => {
  proven = new Map([["alice", alice.nostrPubkey]]);
  asked = [];
  serving = true;
  decisions = [];
  output = [];
  hungUp = [];
  shell = null;
  ended = [];
  opening = () => {};
  answer = () => Promise.resolve("allow");
});
// Every caller goes, and its shells with it: the next test has none of them.
afterEach(() => {
  for (const peerId of [...proven.keys()]) {
    proven.delete(peerId);
    hangUpUnproven(peerId);
  }
});

let requests = 0;
/** An offer signed with `keys`, as it arrives from `peerId`. */
async function send(peerId: string, keys = alice): Promise<void> {
  const body = {
    v: PROTOCOL_VERSION,
    reqId: `request${String(requests++)}`,
    pubkey: keys.nostrPubkey,
    screenName: "Alice",
  };
  const transcript = signatures.systemTranscript(OFFER_TAG, offerFields(body, peerId, "host"));
  const sig = bytesToHex(await signBytes(keys.nostrPrivKey, transcript));
  offer({ ...body, cols: 80, rows: 24, sig }, peerId);
}

/** One, and the host's answer. */
async function call(peerId: string, keys = alice): Promise<DecidePayload | null> {
  await send(peerId, keys);
  for (let i = 0; i < 200 && !decisions.length; i++) await Bun.sleep(1);
  return decisions.pop()?.decision ?? null;
}

test("a caller proven to be who it signs as is asked about, and gets a shell", async () => {
  expect(await call("alice")).toMatchObject({ ok: true });
  expect(asked).toEqual([alice.nostrPubkey]);
});

test("one question for each caller, and three at a time; the rest are told to wait", async () => {
  const callers = [alice, mallory, generateKeypair(), generateKeypair()];
  const named = callers.map((keys, at) => ({ keys, peer: `caller${String(at)}` }));
  for (const { keys, peer } of named) proven.set(peer, keys.nostrPubkey);
  const answers: ((answer: "allow" | "deny") => void)[] = [];
  answer = () => new Promise((resolve) => answers.push(resolve));
  const [first, second, third, fourth] = named;
  if (!first || !second || !third || !fourth) throw new Error("four callers");
  await send(first.peer, first.keys);
  while (!asked.length) await Bun.sleep(1);
  expect((await call(first.peer, first.keys))?.error).toBe("EBUSY");
  for (const { keys, peer } of [second, third]) await send(peer, keys);
  while (asked.length < 3) await Bun.sleep(1);
  expect((await call(fourth.peer, fourth.keys))?.error).toBe("EBUSY");
  expect(asked).toHaveLength(3);
  for (const resolve of answers) resolve("deny");
  while (decisions.length < 3) await Bun.sleep(1);
  decisions = [];
  answer = () => Promise.resolve("allow");
  expect(await call(fourth.peer, fourth.keys)).toMatchObject({ ok: true });
});

test("a caller that proves no key, or another one, is refused without a question", async () => {
  proven.set("alice", "old");
  expect((await call("alice"))?.error).toBe(UNPROVEN.old.toCaller);
  proven.set("alice", "failed");
  expect((await call("alice"))?.error).toBe(UNPROVEN.failed.toCaller);
  // An offer with a good signature, from a computer that is another one.
  proven.set("mallory", mallory.nostrPubkey);
  expect((await call("mallory", alice))?.error).toBe(UNPROVEN.failed.toCaller);
  expect(asked).toEqual([]);
  expect(shell).toBeNull();
});

test("a proof that ends while the user thinks opens nothing", async () => {
  answer = () => {
    proven.set("alice", mallory.nostrPubkey);
    return Promise.resolve("allow");
  };
  expect(await call("alice")).toBeNull();
  expect(asked).toHaveLength(1);
  expect(shell).toBeNull();
});

/** A user who thinks until the question is withdrawn. */
const thinks = (signal?: AbortSignal) =>
  new Promise<"deny">((resolve) => {
    signal?.addEventListener("abort", () => {
      resolve("deny");
    });
  });
async function until(is: () => boolean) {
  for (let i = 0; i < 5000 && !is(); i++) await Bun.sleep(1);
}

test("a computer is asked about once at a time, and only a few are", async () => {
  answer = thinks;
  const others = ["bob", "carol", "dave"].map((name) => ({ name, keys: generateKeypair() }));
  for (const { name, keys } of others) proven.set(name, keys.nostrPubkey);
  const calls = [call("alice")];
  await until(() => asked.length === 1);
  calls.push(call("alice"));
  for (const { name, keys } of others) calls.push(call(name, keys));
  const answers = (await Promise.all(calls)).flatMap((each) => each?.error ?? []);
  expect(answers).toEqual(["EBUSY", "EBUSY"]);
  expect(asked).toHaveLength(3);
  expect(new Set(asked).size).toBe(3);
  for (const name of ["alice", ...others.map((each) => each.name)]) {
    proven.delete(name);
    hangUpUnproven(name);
  }
  await until(() => hostAsking.size === 0);
  expect(hostAsking.size).toBe(0);
});

test("an answer given after it was switched off opens nothing", async () => {
  answer = () => {
    serving = false;
    return Promise.resolve("allow");
  };
  expect((await call("alice"))?.error).toBe("EDISABLED");
  expect(shell).toBeNull();
});

test("a shell whose caller goes while it is opened ends, and is not reported open", async () => {
  opening = () => {
    proven.delete("alice");
    hangUpUnproven("alice");
  };
  expect(await call("alice")).toMatchObject({ ok: false });
  expect(ended.filter((surface) => surface === shell)).toHaveLength(1);
});

test("a shell takes and gives nothing once the proof has ended, and closes", async () => {
  const sid = required((await call("alice"))?.sid, "a session");
  const open = required<ByteSurface>(shell, "the shell");
  const typed: string[] = [];
  let closed = false;
  open.onData((bytes) => typed.push(new TextDecoder().decode(bytes)));
  open.onClose(() => (closed = true));
  const type = (text: string) => {
    data(new TextEncoder().encode(text), "alice", { v: PROTOCOL_VERSION, sid });
  };
  type("ls");
  open.write(new TextEncoder().encode("files"));
  proven.set("alice", mallory.nostrPubkey);
  type("rm");
  open.write(new TextEncoder().encode("secret"));
  expect(typed).toEqual(["ls"]);
  expect(output).toEqual([["files", "alice"]]);
  hangUpUnproven("alice");
  expect(closed).toBe(true);
});

test("whoever has a shell is told when no more are given; one who is gone is not", async () => {
  const sid = required((await call("alice"))?.sid, "a session");
  host.stop();
  expect(hungUp).toEqual([[sid, "alice"]]);
  expect(ended).toHaveLength(1);
  start();

  await call("alice");
  proven.delete("alice");
  hangUpUnproven("alice");
  expect(hungUp).toHaveLength(1);
  expect(ended).toHaveLength(2);
});
