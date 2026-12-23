// Whose site an announcement in the site lobby is, over a stand-in for the rooms
// a page joins: this one, and file sharing's with its signed announcements.

import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { bytesToHex } from "../../../std/hex.ts";
import { generateKeypair, signBytes } from "../../identity/internal/keys.ts";
import { systemTranscript } from "../../identity/internal/system-signature.ts";
import * as neighborsIdentity from "../../neighbors/identity.ts";
import { helloFields } from "../../neighbors/internal/hello.ts";
import * as neighbors from "../../neighbors/internal/lobby.ts";
import * as neighborsProtocol from "../../neighbors/internal/protocol.ts";
import {
  fetchHead,
  fetchPage,
  fetchPost,
  getServers,
  hostnameFor,
  onServersChanged,
  resolveHost,
  siteLabel,
} from "../../web.ts";
import * as fabric from "../../yorenet/internal/fabric.ts";
import * as signatures from "../post-signature.ts";
import * as protocol from "../protocol.ts";
import * as lobby from "./lobby.ts";

type Recv = (payload: unknown, peerId: string) => unknown;
/** room → action → its receiver */
const rooms = new Map<string, Map<string, Recv>>();
/** What this computer sent: room, action, payload. */
let sent: [string, string, unknown][] = [];
const restore: { mockRestore(): void }[] = [];

beforeEach(async () => {
  sent = [];
  const me = generateKeypair();
  restore.push(
    spyOn(neighborsIdentity, "getIdentity").mockResolvedValue({
      hostname: "Me",
      pubkey: me.nostrPubkey,
    } as never),
    spyOn(fabric, "getTrystero").mockReturnValue({
      selfId: "me",
      joinRoom: (_app: unknown, room: string) => {
        const heard = new Map<string, Recv>();
        rooms.set(room, heard);
        return {
          makeAction: (name: string) => [
            (payload: unknown) => sent.push([room, name, payload]),
            (fn: Recv) => heard.set(name, fn),
          ],
          onPeerJoin() {},
          onPeerLeave() {},
          leave() {},
        };
      },
    } as never),
  );
  await neighbors.start();
  await lobby.start();
});

afterEach(() => {
  lobby.stop();
  neighbors.stop();
  for (const spy of restore.splice(0)) spy.mockRestore();
});

let ts = Date.now();

/** A computer whose page has the peer id `peerId`. */
function computer(peerId: string) {
  const { nostrPubkey: pubkey, nostrPrivKey } = generateKeypair();
  return {
    pubkey,
    /** The signed announcement in file sharing's lobby. */
    async signed(hostname: string, from = peerId) {
      const body = { v: neighborsProtocol.PROTOCOL_VERSION, hostname, pubkey, peerId, ts: ++ts };
      const sig = bytesToHex(
        await signBytes(
          nostrPrivKey,
          systemTranscript(neighborsProtocol.HELLO_TAG, helloFields(body)),
        ),
      );
      const changed = Promise.withResolvers<undefined>();
      setTimeout(changed.resolve, 50);
      const off = onServersChanged(() => {
        changed.resolve(undefined);
      });
      rooms.get(neighborsProtocol.ROOM)?.get(neighborsProtocol.ACT_HELLO)?.({ ...body, sig }, from);
      await changed.promise;
      off();
    },
  };
}

/** An announcement in the site lobby, as it has always been: anybody can send it. */
function site(peerId: string, pubkey: string, hostname: string) {
  rooms.get(protocol.ROOM)?.get(protocol.ACT_HELLO)?.(
    { v: protocol.PROTOCOL_VERSION, hostname, pubkey, serving: true, ts: 1 },
    peerId,
  );
}

test("a site is its computer's once that has signed for the same connection", async () => {
  const friend = computer("f");
  site("f", friend.pubkey, "Friend's PC");
  expect(getServers()).toMatchObject([{ hostname: "", pubkey: friend.pubkey }]);
  expect(getServers().map(siteLabel)).toEqual([`Unverified (${friend.pubkey.slice(0, 8)})`]);
  expect(resolveHost("Friend's PC")).toBeNull();
  expect(resolveHost("")).toBeNull();
  expect(hostnameFor(friend.pubkey)).toBeNull();
  // Its key is an address all the same: whoever answers there has to prove it.
  expect(resolveHost(friend.pubkey)).toBe(friend.pubkey);

  await friend.signed("Friend's PC");
  expect(getServers().map(siteLabel)).toEqual(["Friend's PC"]);
  expect(resolveHost("friend's pc")).toBe(friend.pubkey);

  // An older link may have the name as that computer writes it.
  await friend.signed("my.mac");
  expect(getServers().map(siteLabel)).toEqual(["my-mac"]);
  expect(resolveHost("my.mac")).toBe(friend.pubkey);
});

test("nobody else has that computer's name, key or place", async () => {
  const friend = computer("f");
  const other = computer("o");
  site("f", friend.pubkey, "OLD-PC");
  await friend.signed("OLD-PC");

  // Its key, over another connection; also with a copy of what it signed.
  site("o", friend.pubkey, "OLD-PC");
  await friend.signed("OLD-PC", "o");
  expect(getServers()).toHaveLength(1);
  expect(lobby.getRoster().map(({ peerId, hostname }) => [peerId, hostname])).toEqual([
    ["f", "OLD-PC"],
    ["o", ""],
  ]);

  // Its name, with a key of its own; and with somebody else's announced key.
  await other.signed("old-pc");
  site("o", other.pubkey, "OLD-PC");
  expect(getServers().map(siteLabel)).toEqual(["OLD-PC", `old-pc·${other.pubkey.slice(0, 4)}`]);
  site("o", "e".repeat(64), "OLD-PC");
  expect(getServers().map(siteLabel)).toEqual(["OLD-PC", "Unverified (eeeeeeee)"]);
  expect(resolveHost("OLD-PC")).toBe(friend.pubkey);
});

test("a site is asked in its key's own room only, whatever the list says", async () => {
  const friend = computer("f");
  await friend.signed("KITCHEN-PC");
  // The same id and the same key, from anybody.
  site("f", friend.pubkey, "KITCHEN-PC");
  expect(getServers().map(siteLabel)).toEqual(["KITCHEN-PC"]);
  const sign = spyOn(signatures, "signPost").mockResolvedValue({ secret: "mine" } as never);
  try {
    const answers = await Promise.allSettled([
      fetchPage(friend.pubkey, "/", {}),
      fetchHead(friend.pubkey, "/"),
      fetchPost(friend.pubkey, "/book", { name: "me" }),
    ]);
    for (const answer of answers)
      expect(answer).toMatchObject({ status: "rejected", reason: { code: "EOFFLINE" } });
  } finally {
    sign.mockRestore();
  }
  const asked = sent.filter(([, action]) => action !== protocol.ACT_HELLO);
  expect(asked).toEqual([]);
  expect(JSON.stringify(sent)).not.toContain("mine");
}, 20_000);

test("a key is a key", () => {
  for (const pubkey of ["", "e", "E".repeat(64), "e".repeat(65), "../x", null])
    site("e", pubkey as string, "X");
  expect(lobby.getRoster()).toEqual([]);
});
