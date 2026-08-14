import { describe, expect, test } from "bun:test";
import { EventCoalescer, WatchTable } from "./watch-table.ts";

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
});
