import { expect, test } from "bun:test";
import { areTwoEntries } from "./two-entries.ts";

async function areTwo(from: string, to: string, folders: Record<string, string[]>) {
  const asked: string[] = [];
  const two = await areTwoEntries(from, to, (folder) => {
    asked.push(folder);
    const names = folders[folder];
    return names ? Promise.resolve(names) : Promise.reject(new Error("not to be listed"));
  });
  expect(asked.length).toBeLessThanOrEqual(1);
  return two;
}

test("two paths are two items only where both names are listed", async () => {
  expect(await areTwo("/Strasse", "/Straße", { "/": ["Strasse"] })).toBe(false);
  expect(await areTwo("/Strasse", "/Straße", { "/": ["Strasse", "Straße"] })).toBe(true);
  expect(await areTwo("/.part", "/notes", { "/": [".part", "notes"] })).toBe(true);
  // Asked for in a spelling that is not listed.
  expect(await areTwo("/NOTES", "/Notes", { "/": ["Notes"] })).toBe(false);
});

test("it is decided where the paths part", async () => {
  const folders = { "/": ["Plans", "old"], "/Plans": ["a", "b"] };
  expect(await areTwo("/Plans/a", "/plans/a", folders)).toBe(false);
  expect(await areTwo("/Plans/a", "/old/a", folders)).toBe(true);
  expect(await areTwo("/Plans/a", "/Plans/b", folders)).toBe(true);
  expect(await areTwo("/Plans/a", "/Plans/a", folders)).toBe(false);
  expect(areTwo("/shut/a", "/shut/b", folders)).rejects.toThrow("not to be listed");
});

test("an accent that is listed the other way is still that name", async () => {
  const [one, two] = ["caf\u00e9", "cafe\u0301"];
  expect(await areTwo("/.part", `/${one}`, { "/": [".part", two] })).toBe(true);
  expect(await areTwo(`/${one}`, `/${two}`, { "/": [two] })).toBe(false);
  expect(await areTwo(`/${one}`, `/${two}`, { "/": [one, two] })).toBe(true);
});
