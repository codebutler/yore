import { afterEach, expect, jest, test } from "bun:test";
import { bytesToHex } from "../../../std/hex.ts";
import { generateKeypair, signBytes } from "../../identity/internal/keys.ts";
import { systemTranscript } from "../../identity/internal/system-signature.ts";
import { descriptionPrints } from "../../../platform/connection-prints.ts";
import {
  installPeerProof,
  PROOF_ACTION,
  PROOF_TAG,
  PROOF_TIME_MS,
  proofText,
  type PeerProof,
} from "./peer-proof.ts";
import {
  connectedPair,
  FakeRoom,
  joinRooms,
  randomPrint,
  sdpWith,
} from "./testing/fake-connections.ts";

const proofs: PeerProof[] = [];
afterEach(() => {
  for (const proof of proofs.splice(0)) proof.stop();
  jest.useRealTimers();
});

const settled = () => Bun.sleep(100);
const until = async (ready: () => boolean) => {
  while (!ready()) await Bun.sleep(5);
};

function computer(timeMs = PROOF_TIME_MS) {
  const identity = generateKeypair();
  const room = new FakeRoom();
  const proof = installPeerProof(room, {
    app: "yore-test",
    room: "hall",
    timeMs,
    key: () => Promise.resolve(identity.nostrPubkey),
    sign: async (_key, text) =>
      bytesToHex(await signBytes(identity.nostrPrivKey, systemTranscript(PROOF_TAG, [text]))),
  });
  proofs.push(proof);
  return { key: identity.nostrPubkey, room, proof };
}

const saying = (room: FakeRoom, t: "ask" | "is") =>
  room.sent
    .map((sent) => sent.data as { t: string; c: string; key?: string; sig?: string })
    .filter((data) => data.t === t);

test("two computers prove their keys to each other", async () => {
  const ada = computer();
  const bob = computer();
  joinRooms(ada.room, "ada", bob.room, "bob");
  expect(ada.proof.keyOf("bob")).toBeNull();
  expect(ada.proof.standing("bob")).toBe("waiting");
  expect(await ada.proof.whenProven("bob")).toBe(bob.key);
  expect(await bob.proof.whenProven("ada")).toBe(ada.key);
  expect([...ada.proof.keys()]).toEqual([["bob", bob.key]]);
  expect(ada.proof.standing("bob")).toBe("proven");
});

test("a computer in between that passes every message on proves nothing", async () => {
  const ada = computer();
  const bob = computer();
  // It goes by bob's peer id towards ada, and by ada's towards bob, over a
  // connection of its own to each.
  const [adaToMiddle] = connectedPair();
  const [bobToMiddle] = connectedPair();
  let passed = 0;
  ada.room.deliver = (action, data) => {
    passed++;
    queueMicrotask(() => {
      bob.room.receive(action, data, "ada");
    });
  };
  bob.room.deliver = (action, data) => {
    passed++;
    queueMicrotask(() => {
      ada.room.receive(action, data, "bob");
    });
  };
  ada.room.join("bob", adaToMiddle);
  bob.room.join("ada", bobToMiddle);
  await settled();
  // Both answered the other's question, and signed it.
  expect(saying(ada.room, "is")).toHaveLength(1);
  expect(saying(bob.room, "is")).toHaveLength(1);
  expect(passed).toBeGreaterThanOrEqual(4);
  expect(ada.proof.keyOf("bob")).toBeNull();
  expect(bob.proof.keyOf("ada")).toBeNull();
  expect(ada.proof.standing("bob")).toBe("failed");
  expect(ada.proof.keys().size).toBe(0);
});

test("an old proof, a second one and an answer to its maker are dropped", async () => {
  const ada = computer();
  const bob = computer();
  const { toB } = joinRooms(ada.room, "ada", bob.room, "bob");
  await settled();
  const [old] = saying(bob.room, "is");
  expect(old).toBeDefined();
  expect(ada.proof.keyOf("bob")).toBe(bob.key);
  // Again on the same connection: nothing was asked.
  let changes = 0;
  ada.proof.onChange(() => changes++);
  ada.room.receive(PROOF_ACTION, old, "bob");
  await settled();
  expect(changes).toBe(0);
  // The same connection seen as new by somebody who asks afresh.
  const eve = computer();
  eve.room.join("bob", toB);
  eve.room.receive(PROOF_ACTION, old, "bob");
  const [question] = saying(eve.room, "ask");
  eve.room.receive(PROOF_ACTION, { ...old, c: question?.c }, "bob");
  await settled();
  expect(eve.proof.keyOf("bob")).toBeNull();
  expect(eve.proof.standing("bob")).toBe("failed");
});

test("an answer sent back to who made it is no proof", async () => {
  const ada = computer();
  const [connection] = connectedPair();
  ada.room.deliver = (action, data) => {
    queueMicrotask(() => {
      ada.room.receive(action, data, "mirror");
    });
  };
  ada.room.join("mirror", connection);
  expect(await ada.proof.whenProven("mirror")).toBeNull();
  expect(saying(ada.room, "is").length).toBeGreaterThan(0);
  expect(ada.proof.keyOf("mirror")).toBeNull();
  expect(ada.proof.standing("mirror")).toBe("failed");
});

test("another certificate or another connection ends a proof at once", async () => {
  const ada = computer();
  const bob = computer();
  const { toB } = joinRooms(ada.room, "ada", bob.room, "bob");
  await settled();
  expect(ada.proof.keyOf("bob")).toBe(bob.key);
  const link = ada.proof.linkOf("bob");
  expect([typeof link, ada.proof.linkOf("bob"), ada.proof.linkOf("nobody")]).toEqual([
    "number",
    link,
    null,
  ]);
  const lost: (string | null)[] = [];
  ada.proof.onChange((peerId) => lost.push(ada.proof.keyOf(peerId)));
  const before = toB.remoteDescription;
  void toB.setRemoteDescription({ type: "offer", sdp: sdpWith(randomPrint()) });
  expect(ada.proof.keyOf("bob")).toBeNull();
  expect(ada.proof.linkOf("bob")).toBeNull();
  expect(ada.proof.keys().size).toBe(0);
  expect(lost).toEqual([null]);
  // For good, also when the first one is named again.
  void toB.setRemoteDescription(before ?? { type: "offer", sdp: "" });
  expect(await ada.proof.whenProven("bob")).toBeNull();
  expect(ada.proof.standing("bob")).toBe("failed");

  const [another] = connectedPair();
  const cleo = computer();
  joinRooms(ada.room, "ada", cleo.room, "cleo");
  expect(await ada.proof.whenProven("cleo")).toBe(cleo.key);
  lost.length = 0;
  const first = ada.proof.linkOf("cleo");
  ada.room.peers.cleo = another;
  expect(ada.proof.keyOf("cleo")).toBeNull();
  expect(ada.proof.keys().size).toBe(0);
  ada.room.join("cleo", another);
  expect(lost).toEqual([null]);
  expect(ada.proof.standing("cleo")).toBe("waiting");
  const second = ada.proof.linkOf("cleo");
  expect([typeof second, second === first]).toEqual(["number", false]);
});

test("the same descriptions again leave a proof as it is", async () => {
  const ada = computer();
  const bob = computer();
  const { toB } = joinRooms(ada.room, "ada", bob.room, "bob");
  await settled();
  const lower = sdpWith(...(toB.remoteDescription?.sdp.match(/sha-256 \S+/g) ?? []));
  void toB.setRemoteDescription({ type: "offer", sdp: lower.toLowerCase() });
  expect(ada.proof.keyOf("bob")).toBe(bob.key);
});

test("a computer that never answers is an older Yore; one that only asks is unverified", async () => {
  jest.useFakeTimers();
  const ada = computer();
  const [old] = connectedPair();
  const [silent] = connectedPair();
  ada.room.join("old", old);
  ada.room.join("silent", silent);
  ada.room.receive(PROOF_ACTION, { v: 1, t: "ask", c: "a".repeat(64) }, "silent");
  const waiting = ada.proof.whenProven("old");
  jest.advanceTimersByTime(PROOF_TIME_MS - 1);
  expect(ada.proof.standing("old")).toBe("waiting");
  jest.advanceTimersByTime(1);
  expect(await waiting).toBeNull();
  expect(ada.proof.standing("old")).toBe("old");
  expect(ada.proof.standing("silent")).toBe("failed");
  // Asked several times, always the same question.
  const asked = saying(ada.room, "ask");
  expect(new Set(asked.map((data) => data.c)).size).toBe(2);
});

test("a proof that comes after its time is dropped, and a new question can be answered", async () => {
  const ada = computer(50);
  const bob = computer();
  joinRooms(ada.room, "ada", bob.room, "bob");
  const pass = bob.room.deliver;
  const held: unknown[] = [];
  bob.room.deliver = (_action, data) => held.push(data);
  await until(() => saying(bob.room, "is").length === 1);
  await until(() => ada.proof.standing("bob") !== "waiting");
  const late = held.find((data) => (data as { t: string }).t === "is");
  expect((late as { c: string }).c).toBe(saying(ada.room, "ask")[0]?.c ?? "");
  ada.room.receive(PROOF_ACTION, late, "bob");
  await settled();
  expect(ada.proof.keyOf("bob")).toBeNull();
  // Not at once, whoever asks for it.
  ada.proof.ask("bob");
  expect(new Set(saying(ada.room, "ask").map((data) => data.c)).size).toBe(1);
  bob.room.deliver = pass;
  jest.spyOn(performance, "now").mockReturnValue(performance.now() + 60_000);
  ada.proof.ask("bob");
  jest.restoreAllMocks();
  await until(() => ada.proof.standing("bob") === "proven");
  expect(ada.proof.keyOf("bob")).toBe(bob.key);
});

test("leaving, stopping and an unknown peer answer whoever waits", async () => {
  const ada = computer();
  const [connection] = connectedPair();
  ada.room.join("bob", connection);
  const waiting = ada.proof.whenProven("bob");
  ada.room.leave("bob");
  expect(await waiting).toBeNull();
  expect(await ada.proof.whenProven("nobody")).toBeNull();
  ada.room.join("bob", connection);
  const again = ada.proof.whenProven("bob");
  ada.proof.stop();
  expect(await again).toBeNull();
  expect(ada.proof.keyOf("bob")).toBeNull();
});

test("a room whose connections are not watched proves nothing", async () => {
  const ada = computer();
  const bob = computer();
  joinRooms(ada.room, "ada", bob.room, "bob");
  await settled();
  const cleo = computer();
  cleo.room.join("bob", { localDescription: null, remoteDescription: null });
  expect(cleo.room.sent).toHaveLength(0);
  expect(cleo.proof.keyOf("bob")).toBeNull();
});

test("only so many answers are signed for one connection", async () => {
  const ada = computer();
  const [connection] = connectedPair();
  ada.room.join("bob", connection);
  await settled();
  for (let i = 0; i < 100; i++)
    ada.room.receive(PROOF_ACTION, { v: 1, t: "ask", c: i.toString(16).padStart(64, "0") }, "bob");
  await until(() => saying(ada.room, "is").length >= 30);
  await settled();
  expect(saying(ada.room, "is")).toHaveLength(30);
});

test("the signed text keeps its parts apart and has one form for a fingerprint", () => {
  const proof = {
    app: "a",
    room: "b",
    key: "k",
    challenge: "c",
    prints: { own: ["sha-256 11"], theirs: ["sha-256 22"] },
  };
  const text = proofText(proof);
  expect(text).toBe("1:a1:b5:first1:k1:c1:110:sha-256 111:110:sha-256 22");
  expect(proofText({ ...proof, app: "a1:b", room: "" })).not.toBe(text);
  expect(
    proofText({ ...proof, prints: { own: proof.prints.theirs, theirs: proof.prints.own } }),
  ).toContain("6:second");
  expect(proofText({ ...proof, prints: { own: ["x"], theirs: ["x"] } })).toBeNull();
  // All of them, in one order, whatever the description's.
  expect(
    descriptionPrints(
      "v=0\r\na=fingerprint:SHA-256 AB:CD\r\nm=x\r\na=fingerprint:sha-1 01:02\na=fingerprint:sha-256 ab:cd\r\n",
    ),
  ).toEqual(["sha-1 0102", "sha-256 abcd"]);
});
