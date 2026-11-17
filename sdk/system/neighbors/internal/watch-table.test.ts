import { describe, expect, test } from "bun:test";
import { EventCoalescer, OpenFolders, WatchTable } from "./watch-table.ts";

describe("netFS watches", () => {
  test("retains watches for a peer's connection and purges them on leave", () => {
    const table = new WatchTable();
    table.watch("a", "/Shared");
    expect(table.peersWatching("/Shared")).toEqual(["a"]);
    table.purgePeer("a");
    expect(table.peersWatching("/Shared")).toEqual([]);
  });

  test("coalesces repeated changes for a peer and directory", async () => {
    const events: string[] = [];
    const coalescer = new EventCoalescer(5, (peer, dir, kind) =>
      events.push(`${peer}:${dir}:${kind}`),
    );
    coalescer.push("a", "/Shared", "write");
    coalescer.push("a", "/Shared", "change");
    await Bun.sleep(15);
    expect(events).toEqual(["a:/Shared:change"]);
  });

  // The Yore File Protocol's watch lifecycle across versions. KIND_UNWATCH
  // was added inside protocol version 2: a host answers an unknown kind
  // EINVAL, and a client never sends one it does not know.
  test("new host: an unwatch drops the share and everything below it, nothing else", () => {
    const table = new WatchTable();
    table.watch("a", "/");
    table.watch("a", "/Shared");
    table.watch("a", "/Shared/sub");
    table.watch("a", "/Photos");
    table.watch("b", "/Shared");
    table.unwatch("a", "/Shared");
    expect(table.peersWatching("/Shared")).toEqual(["b"]);
    expect(table.peersWatching("/Shared/sub")).toEqual([]);
    expect(table.peersWatching("/Photos")).toEqual(["a"]);
    // A disconnect ("/") drops all of that peer's watches.
    table.unwatch("a", "/");
    expect(table.peersWatching("/")).toEqual([]);
    expect(table.peersWatching("/Photos")).toEqual([]);
    expect(table.peersWatching("/Shared")).toEqual(["b"]);
  });

  test("old client, new host: a peer that never unwatches keeps its watch until it leaves", () => {
    const table = new WatchTable();
    table.watch("old", "/Shared");
    expect(table.peersWatching("/Shared")).toEqual(["old"]);
    table.purgePeer("old");
    expect(table.peersWatching("/Shared")).toEqual([]);
  });

  test("new client: only what is open is heard, whatever an old host keeps pushing", () => {
    const open = new OpenFolders();
    expect(open.hears("k", "/")).toBe(false);
    open.add("k", "/");
    open.add("k", "/Shared");
    expect(open.hears("k", "/")).toBe(true);
    expect(open.hears("k", "/Shared")).toBe(true);
    expect(open.hears("k", "/Shared/sub")).toBe(true);
    expect(open.hears("k", "/Photos")).toBe(false);
    expect(open.hears("k", "/SharedX")).toBe(false);
    // Unmounted: an old host's pushes for it are dropped.
    open.remove("k", "/Shared");
    expect(open.hears("k", "/Shared")).toBe(false);
    expect(open.hears("k", "/")).toBe(true);
    // Disconnected: nothing of the peer is heard.
    open.add("k", "/Photos");
    open.remove("k", "/");
    expect(open.hears("k", "/")).toBe(false);
    expect(open.hears("k", "/Photos")).toBe(false);
  });
});
