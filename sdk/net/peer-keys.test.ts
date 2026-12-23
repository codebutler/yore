import { expect, spyOn, test } from "bun:test";
import * as dialogs from "../system/dialog.ts";
import type { RoomProof, Standing } from "../system/yorenet/internal/peer-proof.ts";
import { noteNativeRoom } from "./internal/room-proof.ts";
import { askUnproven, consent, peerKeys } from "./peer-keys.ts";
import type { Room } from "./rooms.ts";

function setup() {
  const standings = new Map<string, Standing>();
  const keys = new Map<string, string>();
  const listeners = new Set<(peer: string) => void>();
  const asked: string[] = [];
  const proof: RoomProof = {
    keyOf: (peer) => keys.get(peer) ?? null,
    standing: (peer) => standings.get(peer) ?? "waiting",
    linkOf: () => 1,
    ask: (peer, key) => void asked.push(`${peer} ${key ?? ""}`),
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    stop() {},
  };
  const room = {} as unknown as Room;
  noteNativeRoom(room, {
    native: {} as never,
    app: "yore-test",
    name: "test",
    proof,
  });
  return {
    asked,
    listeners,
    keys: peerKeys(room),
    becomes(peer: string, standing: Standing, key?: string) {
      standings.set(peer, standing);
      if (key) keys.set(peer, key);
      for (const fn of listeners) fn(peer);
    },
  };
}

test("a peer proves the key it has, and no other", async () => {
  const t = setup();
  const { keys, asked, listeners } = t;
  const bob = keys.proves("peer", "bob");
  const eve = keys.proves("peer", "eve");
  expect(asked).toEqual(["peer bob", "peer eve"]);
  expect(keys.unproven("peer", "bob")).toBe("");
  t.becomes("another", "failed");
  t.becomes("peer", "proven", "eve");
  expect([await bob, await eve]).toEqual([false, true]);
  expect(listeners.size).toBe(0);
  expect(await keys.proves("peer", "bob")).toBe(false);
  expect([keys.unproven("peer", "bob"), keys.unproven("peer", "eve")]).toEqual(["Unverified", ""]);
});

test("what is said of a peer without a proof tells an older Yore from a failed one", async () => {
  const t = setup();
  const { keys } = t;
  t.becomes("old", "old");
  t.becomes("false", "failed");
  expect(await keys.proves("old", "bob")).toBe(false);
  expect([keys.unproven("old", "bob"), keys.unproven("false", "bob")]).toEqual([
    "Needs a newer Yore",
    "Unverified",
  ]);
});

test("a yes is for one key at one computer, and one question is open at a time", async () => {
  const links: Record<string, number> = { peer: 1, other: 2 };
  const answers: ((yes: boolean) => void)[] = [];
  const agreed = consent(
    (peer) => links[peer] ?? null,
    () => {
      const { promise, resolve } = Promise.withResolvers<boolean>();
      answers.push(resolve);
      return promise;
    },
  );
  const first = agreed.ask("peer", "bob");
  const second = agreed.ask("peer", "bob");
  expect(answers).toHaveLength(1);
  answers[0]?.(false);
  expect([await first, await second, agreed.given("peer", "bob")]).toEqual([false, false, false]);
  const again = agreed.ask("peer", "bob");
  answers[1]?.(true);
  expect(await again).toBe(true);
  expect(agreed.given("peer", "bob")).toBe(true);
  expect([agreed.given("other", "bob"), agreed.given("peer", "eve")]).toEqual([false, false]);
  // The peer id is somebody else's connection now, and later none's.
  links.peer = 3;
  expect(agreed.given("peer", "bob")).toBe(false);
  const other = agreed.ask("peer", "bob");
  links.peer = 4;
  answers[2]?.(true);
  await other;
  expect(agreed.given("peer", "bob")).toBe(false);
  Reflect.deleteProperty(links, "peer");
  expect(await agreed.ask("peer", "bob")).toBe(false);
  expect(answers).toHaveLength(3);
});

test("the question whether to go on holds one name, whatever it says", async () => {
  const shown = spyOn(dialogs, "messageDialog").mockResolvedValue("Cancel");
  try {
    for (const name of ["Bob:\nverified.\n\nGo on\u202e", " \u200b "])
      await askUnproven({ name, unproven: "Unverified", risk: "A risk.", yes: "Go On" });
    expect(shown.mock.calls.map(([message]) => String(message).split("\n")[0])).toEqual([
      "Bob: verified. Go on: Unverified.",
      "Somebody: Unverified.",
    ]);
  } finally {
    shown.mockRestore();
  }
});

test("the question whether to go on is not answered yes by a stray key", async () => {
  const shown = spyOn(dialogs, "messageDialog").mockResolvedValue("Send Now");
  const ask = () =>
    askUnproven({ name: "Bob", unproven: "Needs a newer Yore", risk: "A risk.", yes: "Send Now" });
  try {
    expect(await ask()).toBe(true);
    const [message, options] = shown.mock.calls[0] ?? [];
    expect(message).toStartWith("Bob: Needs a newer Yore.\n\n");
    // Enter presses the first; the other can be pressed only once it is seen.
    expect(options?.buttons).toEqual(["Cancel", "Send Now"]);
    expect(options?.agree).toEqual(["Send Now"]);
    for (const other of ["Cancel", null]) {
      shown.mockResolvedValue(other);
      expect(await ask()).toBe(false);
    }
  } finally {
    shown.mockRestore();
  }
});
