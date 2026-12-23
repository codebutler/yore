import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDesktopEntry } from "../desktop-entry.ts";
import { entryId, programEntries, type ProgramEntry } from "./program-entries.ts";

let data = "";
beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), "yore-entries-"));
});
afterEach(() => {
  rmSync(data, { recursive: true, force: true });
});
const file = (id: string) => join(data, "applications", `${id}.desktop`);
const game = (name: string, more: Partial<ProgramEntry> = {}): ProgramEntry => ({
  id: entryId("dosbox", name),
  name,
  exec: ["yore-dosbox", `dosbox:play/${name}`],
  icon: "px-dosbox",
  menu: true,
  titled: true,
  ...more,
});

test("a game's window finds the game's name and icon by its app id", async () => {
  await programEntries(data, "dosbox").put([game("Major Stryker 1.4", { menu: false })]);
  const id = "dosbox.major-stryker-1-4";
  const entry = parseDesktopEntry(id, readFileSync(file(id), "utf8"));
  expect(entry).toMatchObject({
    name: "Major Stryker 1.4",
    startupWmClass: id,
    noDisplay: true,
    icon: "computer.yore.dosbox",
  });
  expect(entry?.extra).toMatchObject({ "X-Yore-Icon": "px-dosbox", "X-Yore-Titled": "true" });
});

test("a game that is gone takes its entry along, and nobody else's", async () => {
  mkdirSync(join(data, "applications"));
  writeFileSync(file("dosbox.other"), "[Desktop Entry]\nType=Application\nName=O\nExec=o\n");
  const entries = programEntries(data, "dosbox");
  await entries.put([game("a"), game("b")]);
  await entries.put([game("b")]);
  expect(["a", "b", "other"].map((name) => existsSync(file(`dosbox.${name}`)))).toEqual([
    false,
    true,
    true,
  ]);
  // Nor is another program's written over.
  let error: unknown;
  await entries.put([game("other")]).catch((reason: unknown) => (error = reason));
  expect(String(error)).toContain("another program's");
});
