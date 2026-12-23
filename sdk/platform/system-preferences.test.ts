import { Glob } from "bun";
import { expect, test } from "bun:test";
import { isSystemPreference } from "./system-preferences.ts";

const ROOT = `${import.meta.dir}/../..`;
const read = (path: string) => Bun.file(`${ROOT}/${path}`).text();

// A key is shared only once the module that declares it was loaded: a plain
// read before that asks the program's own storage, which says "not set".
test("a system preference is read and written only by the module that declares it", async () => {
  const sources = new Map<string, string>();
  for (const folder of ["sdk", "shell", "apps"])
    for await (const path of new Glob(`${folder}/**/*.{ts,tsx}`).scan(ROOT))
      if (!/\.test\.tsx?$|\/generated\//.test(path)) sources.set(path, await read(path));
  const declared = new Map<string, string>();
  for (const [path, text] of sources)
    for (const [, key = ""] of text.matchAll(/systemPreference\(\s*"([^"]+)"/g))
      declared.set(key, path);
  expect(declared.size).toBeGreaterThan(30);
  const plain: string[] = [];
  for (const [path, text] of sources)
    for (const [, key = ""] of text
      .replace(/^\s*\/\/.*$/gm, "")
      .matchAll(/(?:LocalStorage|storage\.\w+)\(\s*"([^"]+)"/g))
      if (declared.has(key) && declared.get(key) !== path) plain.push(`${path}: ${key}`);
  expect(plain).toEqual([]);
}, 30_000);

test("a letter one app filed is known to every other", async () => {
  await import("../system/mail/internal/ledger.ts");
  expect(isSystemPreference("yore.mail.filed.a1")).toBe(true);
  expect(isSystemPreference("yore.mail.draftKind.a1")).toBe(true);
  expect(isSystemPreference("yore.mail.other")).toBe(false);
});
