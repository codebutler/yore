// What a save that was cut short left is settled once, and nothing is lost.
import { afterEach, beforeEach, expect, spyOn, test as anywhere } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { createXdgTrash } from "../../../sdk/platform/native/linux/trash.ts";
import { bunRenameNew } from "../../../sdk/platform/native/real-file-rename.ts";
import { OWN_KEPT, putBackKept } from "./kept-files.ts";

// (Files are reached through /proc.)
const test = anywhere.skipIf(process.platform !== "linux");

const { uid } = userInfo();
let papers = "";
let bin = "";
let said: string[] = [];
let told: string[] = [];
let warn: { mockRestore(): void };
beforeEach(() => {
  papers = realpathSync(mkdtempSync(join(tmpdir(), "yore-kept-")));
  bin = realpathSync(mkdtempSync(join(tmpdir(), "yore-bin-")));
  said = [];
  told = [];
  warn = spyOn(console, "warn").mockImplementation((...text: unknown[]) => {
    said.push(text.join(" "));
  });
});
afterEach(() => {
  warn.mockRestore();
  rmSync(papers, { recursive: true, force: true });
  rmSync(bin, { recursive: true, force: true });
});

const at = (...names: string[]) => join(papers, ...names);
const text = (...names: string[]) => readFileSync(at(...names), "utf8");
/** As an earlier run left it: `name` in `folder` held `old`. */
function leave(mark: string, name: string, old = "old", folder = "") {
  const kept = `.yore-write-macs-${mark}-1-1-x`;
  mkdirSync(at(folder, kept), { recursive: true });
  writeFileSync(at(folder, kept, name), old);
  return kept;
}
const look = (change = true) =>
  putBackKept([{ name: "Papers", path: papers, change }], {
    trash: createXdgTrash({ home: join(bin, "Trash"), uid }),
    renameNew: bunRenameNew(),
    notify: (text) => told.push(text),
  });
const trashed = () =>
  existsSync(join(bin, "Trash")) ? readdirSync(join(bin, "Trash", "files")).sort() : [];
const inTrash = (name: string) => readFileSync(join(bin, "Trash", "files", name), "utf8");

test("an empty file gets back what it held", async () => {
  leave("a", "empty", "older", "In/Here");
  writeFileSync(at("In", "Here", "empty"), "");
  await look();
  expect(text("In", "Here", "empty")).toBe("older");
  expect(readdirSync(at("In", "Here"))).toEqual(["empty"]);
  expect(trashed()).toEqual([]);
  expect(said).toHaveLength(1);
});

test("one of many pieces comes back whole", async () => {
  const kept = leave("a", "long");
  const old = crypto.getRandomValues(new Uint8Array(65536));
  const long = new Uint8Array(2.5 * 1024 * 1024).map((_, i) => old[i % old.length] ?? 0);
  writeFileSync(at(kept, "long"), long);
  writeFileSync(at("long"), "");
  await look();
  expect(new Uint8Array(readFileSync(at("long")))).toEqual(long);
  expect(readdirSync(papers)).toEqual(["long"]);
  expect(told).toEqual([]);
});

test("where a file has something in it, or is gone, the old one is in the Trash", async () => {
  leave("a", "note");
  writeFileSync(at("note"), "new");
  leave("b", "deleted", "was here");
  // Cut short before all of the old bytes were on the disk.
  leave("c", ".yore-write-macs-c-1-1-x", "ol");
  await look();
  expect(readdirSync(papers)).toEqual(["note"]);
  expect(text("note")).toBe("new");
  expect(trashed()).toEqual([".yore-write-macs-c-1-1-x", "deleted", "note"]);
  expect([inTrash("note"), inTrash("deleted")]).toEqual(["old", "was here"]);
  const record = readFileSync(join(bin, "Trash", "info", "note.trashinfo"), "utf8");
  expect(record).toContain(`Path=${at("note")}\n`);
  expect(said).toHaveLength(3);
  // It is settled: whoever empties or deletes the file later means it.
  writeFileSync(at("note"), "");
  await look();
  expect(text("note")).toBe("");
  expect(said).toHaveLength(3);
});

test("what no Trash takes stays, and is not looked at again", async () => {
  leave("a", "note");
  writeFileSync(at("note"), "new");
  // No folder can be made there.
  writeFileSync(join(bin, "Trash"), "");
  await look();
  expect(readdirSync(papers).sort()).toEqual([".yore-write-old-a-1-1-x", "note"]);
  expect(text(".yore-write-old-a-1-1-x", "note")).toBe("old");
  expect(said).toHaveLength(1);
  expect(told).toHaveLength(1);
  expect(told[0]).toContain(at(".yore-write-old-a-1-1-x"));
  writeFileSync(at("note"), "");
  await look();
  expect(text("note")).toBe("");
  expect(said).toHaveLength(1);
});

test("a link in the place of the kept folder leads nowhere", async () => {
  const outside = join(bin, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "key"), "secret");
  const kept = leave("a", "key");
  let swapped = 0;
  // Asked once the folder is open.
  const asked = spyOn(process as { getuid(): number }, "getuid").mockImplementation(() => {
    if (!swapped++) {
      renameSync(at(kept), at("aside"));
      symlinkSync(outside, at(kept));
    }
    return uid;
  });
  try {
    await look();
  } finally {
    asked.mockRestore();
  }
  expect(swapped).toBeGreaterThan(0);
  expect(readFileSync(join(outside, "key"), "utf8")).toBe("secret");
  expect(inTrash("key")).toBe("old");
  expect(existsSync(at("key"))).toBe(false);
});

test("a folder that takes long keeps nobody from the others", async () => {
  leave("a", "slow", "old", "Slow");
  leave("b", "empty", "older", "Quick");
  writeFileSync(at("Quick", "empty"), "");
  const { promise, resolve } = Promise.withResolvers<string>();
  const done: string[] = [];
  const shares = ["Slow", "Quick"].map((name) => ({ name, path: at(name), change: true }));
  const all = putBackKept(
    shares,
    { trash: { trash: () => promise }, renameNew: bunRenameNew(), notify: () => {} },
    (path) => done.push(path),
  );
  while (!done.length) await new Promise((next) => setTimeout(next, 1));
  expect(done).toEqual([at("Quick")]);
  expect(text("Quick", "empty")).toBe("older");
  resolve("slow");
  await all;
  expect(done).toEqual([at("Quick"), at("Slow")]);
});

test("what this run keeps, and a folder one only looks at, are let be", async () => {
  const own = `.yore-write-${OWN_KEPT}1-1-x`;
  mkdirSync(at(own));
  writeFileSync(at(own, "busy"), "old");
  await look();
  expect(existsSync(at("busy"))).toBe(false);
  expect(text(own, "busy")).toBe("old");
  leave("a", "missing");
  await look(false);
  expect(trashed()).toEqual([]);
  expect(said).toEqual([]);
});
