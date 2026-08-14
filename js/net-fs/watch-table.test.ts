import { describe, expect, test } from "bun:test";
import { EventCoalescer, WatchTable } from "./watch-table.ts";

describe("netFS watches", () => {
  test("registers, expires, and purges watches", () => {
    let now = 0;
    const table = new WatchTable(100, () => now);
    table.watch("a", "/Shared");
    expect(table.peersWatching("/Shared")).toEqual(["a"]);
    now = 101;
    expect(table.peersWatching("/Shared")).toEqual([]);
    table.watch("a", "/Shared");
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
});
