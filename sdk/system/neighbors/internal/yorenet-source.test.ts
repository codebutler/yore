// YoreNet as the first of several neighbor sources, on the desktop's own
// registry: a second source appends its hosts without touching YoreNet's
// records, and yfp:// links keep meaning YoreNet peers.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { NeighborSource } from "./sources.ts";

const SELF = "a".repeat(64);
const BOB = "b".repeat(64);

let roster: { hostname: string; pubkey: string; peerId: string }[] = [];

mock.module("./lobby.ts", () => ({ getRoster: () => roster }));
mock.module("../identity.ts", () => ({
  getIdentitySync: () => ({ pubkey: SELF, hostname: "Me" }),
  getSharingEnabledSync: () => true,
}));
mock.module("./bootstrap.ts", () => ({ ensureNetworkForBrowse: () => {} }));
let listFails: { code: string } | null = null;
mock.module("./client.ts", () => ({
  list: async () => {
    if (listFails) throw Object.assign(new Error("Unable to list"), listFails);
    return [{ name: "Shared", type: "folder", path: "/Shared" }];
  },
  read: async () => null,
  write: async () => {},
}));

const { netFS, yfpPath } = await import("../../neighbors.ts");
const { registerNeighborSource, neighborSources } = await import("./sources.ts");

const macs: NeighborSource = {
  id: "mac",
  idPrefix: "atalk:",
  idFor: (host, remote) => `atalk:${host}:${remote}`,
  parseId: () => null,
  hosts: () => [
    { id: "1", name: "Quadra", icon: "px-mac" },
    { id: "2", name: "Bob" },
    { id: "3", name: "Robert" },
  ],
  fs: {
    list: async () => [{ name: "HD", type: "folder", path: "/HD" }],
    stat: async () => null,
  },
};

let unregister: () => void = () => {};
beforeEach(() => {
  roster = [{ hostname: "Bob", pubkey: BOB, peerId: "p-b" }];
  listFails = null;
});
afterEach(() => unregister());

test("YoreNet registers first, before anything else", () => {
  expect(neighborSources.sources().map((s) => s.id)).toEqual(["yorenet"]);
});

test("a second source appends its hosts; YoreNet's records are unchanged", async () => {
  const before = await netFS.list("/");
  unregister = registerNeighborSource(macs);
  const after = await netFS.list("/");
  expect(after.slice(0, before.length)).toEqual(before);
  expect(after.slice(before.length)).toEqual([
    { id: "atalk:1:/", name: "Quadra", type: "folder", path: "/Quadra", icon: "px-mac" },
    { id: "atalk:2:/", name: "Bob·mac", type: "folder", path: "/Bob·mac", icon: "px-computer" },
    { id: "atalk:3:/", name: "Robert", type: "folder", path: "/Robert", icon: "px-computer" },
  ]);
  expect(await netFS.list("/Bob")).toEqual([
    { name: "Shared", type: "folder", path: "/Bob/Shared", id: `netfs:${BOB}:/Shared` },
  ]);
  expect(await netFS.list("/Quadra")).toEqual([{ name: "HD", type: "folder", path: "/Quadra/HD" }]);
});

test("yfp:// links name YoreNet peers only", () => {
  unregister = registerNeighborSource(macs);
  expect(yfpPath("Bob", "/Shared/a.txt")).toBe("/Neighbors/Bob/Shared/a.txt");
  expect(yfpPath("Me")).toBe("/Neighbors/Me");
  // A peer that is not online keeps its path, as it always did.
  expect(yfpPath("Carol", "/Shared")).toBe("/Neighbors/Carol/Shared");
  // A Mac's folder is not a YoreNet peer's.
  expect(yfpPath("Quadra")).toBe("/Neighbors");
  expect(yfpPath("")).toBe("/Neighbors");
});

test("a peer that does not answer is reported unreachable, not empty", async () => {
  const before = await netFS.list("/");
  listFails = { code: "ETIMEDOUT" };
  expect(await netFS.list("/Bob")).toEqual([]);
  expect(netFS.hostAt("Bob")).toMatchObject({
    state: "error",
    message: "It did not answer in time.",
  });
  // The host's record and the root listing are unchanged by the state.
  expect(await netFS.list("/")).toEqual(before);
  listFails = null;
  expect(await netFS.connect("Bob")).toEqual({ ok: true });
  expect(netFS.hostAt("Bob")!.state).toBe("connected");
  // A failure deeper in is only an empty folder.
  listFails = { code: "EOFFLINE" };
  expect(await netFS.list("/Bob/Shared")).toEqual([]);
  expect(netFS.hostAt("Bob")!.state).toBe("connected");
});
