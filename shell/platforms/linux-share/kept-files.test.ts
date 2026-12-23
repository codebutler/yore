// What a save that was cut short left is put back only where nothing is lost.
import { afterEach, beforeEach, expect, spyOn, test as anywhere } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OWN_KEPT, putBackKept } from "./kept-files.ts";

// (Files are reached through /proc.)
const test = anywhere.skipIf(process.platform !== "linux");

let papers = "";
let said: string[] = [];
let warn: ReturnType<typeof spyOn>;
beforeEach(() => {
  papers = realpathSync(mkdtempSync(join(tmpdir(), "yore-kept-")));
  said = [];
  warn = spyOn(console, "warn").mockImplementation((...text: unknown[]) => {
    said.push(text.join(" "));
  });
});
afterEach(() => {
  warn.mockRestore();
  rmSync(papers, { recursive: true, force: true });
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
const look = (change = true) => putBackKept([{ name: "Papers", path: papers, change }], null);

test("a file that is missing or empty gets back what it held", async () => {
  leave("a", "missing");
  leave("b", "empty", "older", "In/Here");
  writeFileSync(at("In", "Here", "empty"), "");
  await look();
  expect(text("missing")).toBe("old");
  expect(text("In", "Here", "empty")).toBe("older");
  expect(readdirSync(papers).sort()).toEqual(["In", "missing"]);
  expect(readdirSync(at("In", "Here"))).toEqual(["empty"]);
  expect(said).toHaveLength(2);
});

test("anything else stays as it is, and is named", async () => {
  const saved = leave("a", "note");
  writeFileSync(at("note"), "new");
  // Cut short before all of the old bytes were on the disk.
  const part = leave("b", ".yore-write-macs-b-1-1-x");
  const beside = leave("c", "._gone");
  const link = leave("d", "other");
  rmSync(at(link, "other"));
  symlinkSync(at("note"), at(link, "other"));
  const before = readdirSync(papers).sort();
  await look();
  expect(readdirSync(papers).sort()).toEqual(before);
  expect(text("note")).toBe("new");
  expect(text(saved, "note")).toBe("old");
  for (const kept of [saved, part, beside, link])
    expect(said.filter((line) => line.includes(at(kept)))).toHaveLength(1);
});

test("what this run keeps, and a folder one only looks at, are let be", async () => {
  const own = `.yore-write-${OWN_KEPT}1-1-x`;
  mkdirSync(at(own));
  writeFileSync(at(own, "busy"), "old");
  await look();
  expect(existsSync(at("busy"))).toBe(false);
  leave("a", "missing");
  await look(false);
  expect(existsSync(at("missing"))).toBe(false);
  expect(said).toEqual([]);
});
