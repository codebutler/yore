// The names other computers announce in the site lobby, over a stand-in for the
// room it joins.

import { afterEach, expect, spyOn, test } from "bun:test";
import * as fabric from "../../yorenet/internal/fabric.ts";
import { ACT_HELLO, PROTOCOL_VERSION } from "../protocol.ts";
import { provenNames } from "../../neighbors/internal/lobby.ts";
import * as lobby from "./lobby.ts";

afterEach(() => {
  lobby.stop();
});

test("a server is listed under a safe name, and a rename takes over nobody's", async () => {
  type Recv = (payload: unknown, peerId: string) => unknown;
  const heard = new Map<string, Recv>();
  const join = spyOn(fabric, "getTrystero").mockReturnValue({
    joinRoom: () => ({
      makeAction: (name: string) => [() => {}, (fn: Recv) => heard.set(name, fn)],
      onPeerJoin() {},
      onPeerLeave() {},
      leave() {},
    }),
  } as never);
  try {
    await lobby.start();
    const hello = (peerId: string, hostname: string) =>
      heard.get(ACT_HELLO)?.(
        { v: PROTOCOL_VERSION, hostname, pubkey: peerId.repeat(64), serving: true, ts: 1 },
        peerId,
      );
    const names = () => lobby.getRoster().map(({ hostname }) => hostname);
    hello("a", "NEW-PC");
    hello("b", "OLD-PC");
    hello("c", "www.example.com");
    expect(names()).toEqual(["NEW-PC", "OLD-PC", "www-example-com"]);
    hello("a", "Old-PC");
    expect(names()).toEqual(["Old-PC·aaaa", "OLD-PC", "www-example-com"]);

    // A signed announcement of a name comes before these.
    provenNames.label("OLD-PC", "d".repeat(64));
    expect(names()).toEqual(["Old-PC·aaaa", "OLD-PC·bbbb", "www-example-com"]);

    // A key is a key.
    for (const pubkey of ["", "e", "E".repeat(64), "e".repeat(65), "../x"])
      heard.get(ACT_HELLO)?.({ v: PROTOCOL_VERSION, hostname: "X", pubkey, serving: true }, "e");
    expect(names()).toHaveLength(3);
  } finally {
    join.mockRestore();
  }
});
