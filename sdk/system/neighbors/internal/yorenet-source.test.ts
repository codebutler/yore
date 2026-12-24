import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { NeighborSource } from "./sources.ts";

const SELF = "a".repeat(64);
const BOB = "b".repeat(64);

let roster: { hostname: string; pubkey: string; peerId: string }[] = [];

let unproven: { hostname: string; pubkey: string; standing: "old" | "failed" }[] = [];
await mock.module("./lobby.ts", () => ({
  getRoster: () => roster,
  getUnproven: () => unproven,
}));
await mock.module("../identity.ts", () => ({
  getIdentitySync: () => ({ pubkey: SELF, hostname: "Me" }),
  getSharingEnabledSync: () => true,
  getSharedPathsSync: () => ["/Shared"],
}));
await mock.module("./bootstrap.ts", () => ({ ensureNetworkForBrowse: () => {} }));
let listFails: { code: string } | null = null;
await mock.module("./client.ts", () => ({
  list: () => {
    return fixturePromise(() => {
      if (listFails) throw Object.assign(new Error("Unable to list"), listFails);
      return [{ name: "Shared", type: "folder", path: "/Shared" }];
    });
  },
  read: () => fixturePromise(() => null),
  write: () => {
    return fixturePromise(() => {});
  },
  watchOpen: () => {},
  watchClose: () => {
    return fixturePromise(() => {});
  },
  evictForPubkey: () => {},
  onShareListChange: () => () => {},
}));

const { netFS, yfpPath } = await import("../../neighbors.ts");
const { registerNeighborSource, neighborSources } = await import("./sources.ts");

const macs: NeighborSource = {
  id: "mac",
  idPrefix: "atalk:",
  idFor: (host, remote) => `atalk:${host}:${remote}`,
  parseId: () => null,
  hosts: () => [
    { id: "1", name: "Quadra", icon: "px-mac", state: "connected" },
    { id: "2", name: "Bob", state: "connected" },
    { id: "3", name: "Robert", state: "connected" },
  ],
  connect: () => fixturePromise(() => ({ ok: true })),
  disconnect: () => {
    return fixturePromise(() => {});
  },
  volumes: () => fixturePromise(() => [{ id: "HD", name: "HD", mounted: true }]),
  mountVolume: () => fixturePromise(() => ({ ok: true })),
  unmountVolume: () => {
    return fixturePromise(() => {});
  },
  fs: {
    list: () => fixturePromise(() => [{ name: "HD", type: "folder", path: "/HD" }]),
    stat: () => fixturePromise(() => null),
  },
};

let unregister: () => void = () => {};
beforeEach(() => {
  roster = [{ hostname: "Bob", pubkey: BOB, peerId: "p-b" }];
  listFails = null;
  unproven = [];
});
afterEach(() => {
  unregister();
});

test("a computer that has not proven its key is listed with the reason and never asked", async () => {
  unproven = [
    { hostname: "Ann·cccc", pubkey: "c".repeat(64), standing: "old" },
    { hostname: "Eve·dddd", pubkey: "d".repeat(64), standing: "failed" },
  ];
  const hosts = (await neighborSources.sources()[0]?.hosts()) ?? [];
  expect(hosts.map(({ name, state, headline }) => [name, state, headline])).toEqual([
    ["Me", "connected", undefined],
    ["Bob", "available", undefined],
    ["Ann·cccc", "error", "Ann·cccc: Needs a newer Yore"],
    ["Eve·dddd", "error", "Eve·dddd: Unverified"],
  ]);
  listFails = { code: "asked" };
  expect(await netFS.connect("Ann·cccc")).toEqual({
    error:
      "It runs a version of Yore that cannot prove who it is yet. Update it, or reload its page.",
  });
  expect(await netFS.connect("Eve·dddd")).toEqual({
    error: "It did not prove who it is, so nothing is sent to it.",
  });
});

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
  expect(await netFS.connect("Bob")).toEqual({ ok: true });
  expect(await netFS.list("/Bob")).toMatchObject([
    { name: "Shared", path: "/Bob/Shared", id: `netfs:${BOB}:/Shared`, volume: true },
  ]);
  expect(await netFS.list("/Quadra")).toMatchObject([
    { name: "HD", path: "/Quadra/HD", id: "atalk:1:/HD", volume: true, mounted: true },
  ]);
  await netFS.disconnect("Bob");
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
  expect(await netFS.connect("Bob")).toEqual({ error: "It did not answer in time." });
  expect(await netFS.list("/Bob")).toEqual([]);
  expect(netFS.hostAt("Bob")).toMatchObject({
    state: "error",
    message: "It did not answer in time.",
  });
  // The host's record and the root listing are unchanged by the state.
  expect(await netFS.list("/")).toEqual(before);
  listFails = null;
  expect(await netFS.connect("Bob")).toEqual({ ok: true });
  expect(
    requiredFixtureValue(netFS.hostAt("Bob"), "Expected fixture value in yorenet-source.test.ts")
      .state,
  ).toBe("connected");
  await netFS.disconnect("Bob");
  expect(
    requiredFixtureValue(netFS.hostAt("Bob"), "Expected fixture value in yorenet-source.test.ts")
      .state,
  ).toBe("available");
});
