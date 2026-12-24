import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StillSaving, stillSaving } from "./still-saving.ts";

let runtime = "";
beforeEach(() => {
  runtime = mkdtempSync(join(tmpdir(), "yore-still-saving-"));
});
afterEach(() => {
  rmSync(runtime, { recursive: true, force: true });
});

test("a program says what it saves for as long as it does", async () => {
  expect(stillSaving(runtime)).toEqual([]);
  const saves = new StillSaving(runtime, { label: "File Sharing" });
  const disk = Promise.withResolvers<string>();
  const saved = saves.during("/home/ada/Papers/letter", () => disk.promise);
  const said = { pid: process.pid, label: "File Sharing", file: "“letter”", isApp: false };
  expect(stillSaving(runtime)).toEqual([said]);
  // Whoever ends does not wait for it for good.
  await saves.settled(1);
  expect(stillSaving(runtime)).toEqual([said]);
  disk.resolve("done");
  expect(await saved).toBe("done");
  while (stillSaving(runtime).length) await Bun.sleep(20);
  expect(readdirSync(join(runtime, "yore/saving"))).toEqual([]);
});

test("a save that fails fails as it would, and is over", async () => {
  const saves = new StillSaving(runtime, { label: "YoreNet" });
  const failed = saves.during("a", () => Promise.reject(new Error("full")));
  expect(await failed.catch(String)).toBe("Error: full");
  while (stillSaving(runtime).length) await Bun.sleep(20);
});

test("what a killed program left, or nobody can read, counts for nothing", () => {
  const saves = new StillSaving(runtime, { label: "Machines", isApp: true });
  saves.set("macs", "“letter”");
  expect(stillSaving(runtime)[0]?.isApp).toBe(true);
  const at = (name: string) => join(runtime, "yore/saving", name);
  const said = readFileSync(at(String(process.pid)), "utf8");
  // No process has this number.
  writeFileSync(at("2147483646"), said);
  // Another process has the number by now.
  writeFileSync(
    at(String(process.ppid)),
    JSON.stringify({ ...(JSON.parse(said) as object), start: "never" }),
  );
  writeFileSync(at("1x"), said);
  expect(stillSaving(runtime).map(({ pid }) => pid)).toEqual([process.pid]);
  writeFileSync(at(String(process.pid)), "{");
  expect(stillSaving(runtime)).toEqual([]);
  saves.set("macs", null);
});
