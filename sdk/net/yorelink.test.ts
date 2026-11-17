import { requiredProperty as requiredFixtureProperty } from "../std/testing/required.ts";
import { fixturePromise } from "../std/testing/promise.ts";
// Sessions over an in-memory link: the shared values sync, a peer may not
// edit before the host is verified, and leaving tells the others.

import { describe, expect, test } from "bun:test";
import { Y } from "../../vendor/yjs/yjs.mjs";
import type { Session } from "./yorelink.ts";
import "./yorelink.ts";
import { sessionMaker, type LinkStatus } from "./yorelink/internal/session-link.ts";

const tick = () => new Promise((r) => setTimeout(r, 0));

function pair() {
  const docs = [new Y.Doc(), new Y.Doc()];
  for (const [a, b] of [
    [docs[0], docs[1]],
    [docs[1], docs[0]],
  ] as const)
    a.on("update", (u: Uint8Array, origin: unknown) => {
      if (origin !== "remote")
        queueMicrotask(() => {
          Y.applyUpdate(b, u, "remote");
        });
    });
  let peerState = "connecting";
  const peerFns: ((s: LinkStatus) => void)[] = [];
  const status = (state: string): LinkStatus => ({
    state,
    hostName: "Ada",
    hostDocName: "Game",
    participants: [],
  });
  const host = requiredFixtureProperty(sessionMaker, "make", "Missing test capability: make").make(
    docs[0],
    {
      role: "host",
      invite: "yorelink:join?s=x&k=y",
      status: () => status("connected"),
      onStatus: () => {},
      leave: () => {
        return fixturePromise(() => {
          peerState = "disconnected";
          for (const fn of peerFns) fn(status(peerState));
        });
      },
    },
    "Game",
  );
  const peer = requiredFixtureProperty(sessionMaker, "make", "Missing test capability: make").make(
    docs[1],
    {
      role: "peer",
      invite: "yorelink:join?s=x&k=y",
      status: () => status(peerState),
      onStatus: (fn) => void peerFns.push(fn),
      leave: async () => {},
    },
    "",
  );
  const connect = () => {
    peerState = "connected";
    for (const fn of peerFns) fn(status(peerState));
  };
  return { host, peer, connect };
}

describe("Session", () => {
  test("a map, list and text sync both ways", async () => {
    const { host, peer, connect } = pair();
    connect();
    host.map("board").set("4", "X");
    host.list("moves").add({ at: 4 });
    host.text("notes").value = "hello";
    await tick();
    expect(peer.map("board").get("4")).toBe("X");
    expect(peer.list("moves").toList()).toEqual([{ at: 4 }]);
    peer.text("notes").insert(5, " there");
    peer.map("board").set("0", "O");
    await tick();
    expect(host.text("notes").value).toBe("hello there");
    expect(host.map("board").toMap()).toEqual({ "4": "X", "0": "O" });
  });

  test("changes report local or not", async () => {
    const { host, peer, connect } = pair();
    connect();
    const seen: string[] = [];
    host
      .map("m")
      .onChange((c) => seen.push(`${c.key}:${JSON.stringify(c.value)}:${String(c.local)}`));
    host.map("m").set("a", 1);
    peer.map("m").set("b", 2);
    await tick();
    expect(seen).toEqual(["a:1:true", "b:2:false"]);
  });

  test("a peer may not edit before the host is verified", async () => {
    const { peer, connect } = pair();
    expect(peer.canEdit).toBe(false);
    expect(() => {
      peer.map("m").set("a", 1);
    }).toThrow(/not connected/);
    const waiting = peer.waitForHost();
    connect();
    expect(await waiting).toBe(true);
    peer.map("m").set("a", 1);
    expect(peer.map("m").get("a")).toBe(1);
  });

  test("one handle per name; list set and removeAt", () => {
    const { host } = pair();
    expect(host.map("a")).toBe(host.map("a"));
    const list = host.list("l");
    list.add("x");
    list.add("y");
    list.set(0, "z");
    list.removeAt(1);
    expect(list.toList()).toEqual(["z"]);
  });

  test("the host leaving disconnects the peer; a left session refuses edits", async () => {
    const { host, peer, connect } = pair();
    connect();
    const states: string[] = [];
    peer.onStatusChange((s) => states.push(s.state));
    await host.leave();
    expect(states).toEqual(["disconnected"]);
    expect(host.state).toBe("left");
    expect(() => {
      host.map("m").set("a", 1);
    }).toThrow(/left/);
    const s: Session = peer;
    expect(s.canEdit).toBe(false);
  });
});
