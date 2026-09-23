import { describe, expect, test } from "bun:test";
import { vfsScriptEvents } from "./vfs-script-events.ts";

const TRASH = "/Home/Trash";
const move = (from: string, to: string, at: string) => ({
  path: at,
  kind: "move",
  from,
  to,
  id: 7,
});

describe("vfsScriptEvents", () => {
  test("first write is an add, later writes are changes", () => {
    const seen = new Set<unknown>();
    expect(vfsScriptEvents({ path: "/Home/a.txt", id: 7 }, seen, TRASH)).toEqual([
      { topic: "vfs.itemAdded", payload: { path: "/Home/a.txt", id: "7" } },
    ]);
    expect(vfsScriptEvents({ path: "/Home/a.txt", id: 7 }, seen, TRASH)).toEqual([
      { topic: "vfs.itemChanged", payload: { path: "/Home/a.txt", id: "7" } },
    ]);
  });

  test("moving to the Trash is a remove of the old path, reported once", () => {
    const seen = new Set<unknown>([7]);
    const from = "/Home/Documents/a.txt";
    const to = "/Home/Trash/a.txt";
    expect(vfsScriptEvents(move(from, to, from), seen, TRASH)).toEqual([
      { topic: "vfs.itemRemoved", payload: { path: from, id: "7" } },
    ]);
    expect(vfsScriptEvents(move(from, to, to), seen, TRASH)).toEqual([]);
    // moveToTrash then patches icon + originalPath. That is bookkeeping,
    // not a new file appearing in the Trash.
    expect(vfsScriptEvents({ path: to, id: 7, bookkeeping: true }, seen, TRASH)).toEqual([]);
    expect(seen.has(7)).toBe(false);
  });

  test("restoring from the Trash is an add of the new path, reported once", () => {
    const seen = new Set<unknown>();
    const from = "/Home/Trash/a.txt";
    const to = "/Home/Documents/a.txt";
    expect(vfsScriptEvents(move(from, to, from), seen, TRASH)).toEqual([]);
    expect(vfsScriptEvents(move(from, to, to), seen, TRASH)).toEqual([
      { topic: "vfs.itemAdded", payload: { path: to, id: "7" } },
    ]);
    // restoreFromTrash then clears originalPath. That patch is not a change.
    expect(vfsScriptEvents({ path: to, id: 7, bookkeeping: true }, seen, TRASH)).toEqual([]);
    // A later save of the restored file is a change.
    expect(vfsScriptEvents({ path: to, id: 7 }, seen, TRASH)[0].topic).toBe("vfs.itemChanged");
  });

  test("an ordinary move or rename is a change at each end", () => {
    const seen = new Set<unknown>([7]);
    const from = "/Home/Documents/a.txt";
    const to = "/Home/Desktop/b.txt";
    expect(vfsScriptEvents(move(from, to, from), seen, TRASH)).toEqual([
      { topic: "vfs.itemChanged", payload: { path: from, id: "7" } },
    ]);
    expect(vfsScriptEvents(move(from, to, to), seen, TRASH)).toEqual([
      { topic: "vfs.itemChanged", payload: { path: to, id: "7" } },
    ]);
  });

  test("a folder whose name starts with Trash is not the Trash", () => {
    const seen = new Set<unknown>([7]);
    const to = "/Home/Trashcan/a.txt";
    expect(vfsScriptEvents(move("/Home/a.txt", to, to), seen, TRASH)[0].topic).toBe(
      "vfs.itemChanged",
    );
  });

  test("a hard delete (emptying the Trash) is a remove", () => {
    const seen = new Set<unknown>([7]);
    expect(
      vfsScriptEvents({ path: "/Home/Trash/a.txt", id: 7, kind: "remove" }, seen, TRASH),
    ).toEqual([{ topic: "vfs.itemRemoved", payload: { path: "/Home/Trash/a.txt", id: "7" } }]);
    expect(seen.has(7)).toBe(false);
  });
});
