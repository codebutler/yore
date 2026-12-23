import { expect, spyOn, test } from "bun:test";
import { createNamedIcons } from "./named-icons.ts";
import { createProgramIcons } from "./program-icons.ts";
import type { DesktopEntry } from "../../../sdk/platform/native/linux/desktop-entry.ts";
import { FAR } from "../../../sdk/platform/native/linux/icon-theme.ts";
import { glyphForApp } from "../../../sdk/system/icons.ts";

/** Names that start with "far" are far; those with "dead" never answer. */
function icons() {
  const asked: string[] = [];
  const dead = new Set<string>();
  const named = createNamedIcons(
    {
      find: (name) => (name.startsWith("far") ? FAR : name === "none" ? null : `/near/${name}`),
      findAside(name, _size, folder) {
        asked.push(name);
        return dead.has(name) ? new Promise(() => {}) : Promise.resolve(`${folder}/${name}.png`);
      },
    },
    { read: (path) => Promise.resolve(new TextEncoder().encode(path)), limitMs: 30 },
  );
  const read = async (program: string, name: string) =>
    (await named.read(program, name, 22, "/mount"))?.file ?? null;
  return { named, asked, dead, read };
}

test("a picture that is far comes from its program's own folder", async () => {
  const { read, asked } = icons();
  expect(await read("a", "mail")).toBe("/near/mail");
  expect(await read("a", "none")).toBeNull();
  expect(asked).toEqual([]);
  // Asked for twice while it comes, it is read once.
  expect(await Promise.all([read("a", "far"), read("a", "far")])).toEqual([
    "/mount/far.png",
    "/mount/far.png",
  ]);
  expect(asked).toEqual(["far"]);
});

test("what does not answer is not asked again until its program starts anew", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const { read, asked, dead, named } = icons();
  dead.add("far1").add("far2");
  // Two are out at once; the third waits for its turn, and gets none.
  expect(await Promise.all(["far1", "far2", "far3"].map((name) => read("a", name)))).toEqual([
    null,
    null,
    null,
  ]);
  expect(await read("a", "far1")).toBeNull();
  expect(asked).toEqual(["far1", "far2"]);
  // Another program is not held up by it.
  expect(await read("b", "far3")).toBe("/mount/far3.png");
  asked.length = 0;
  named.forget("a");
  expect(await read("a", "far1")).toBeNull();
  // Its two places are still taken by those that never answered.
  expect(asked).toEqual([]);
  warn.mockRestore();
});

test("a program's far icon is tried again when it starts", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const { named, dead } = icons();
  dead.add("far1");
  const pixels = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
  const shown = createProgramIcons({
    icons: { find: () => FAR },
    named,
    decode: () => Promise.resolve(pixels),
    read: () => Promise.reject(new Error("not this one")),
  });
  const picture = () => {
    const glyph = glyphForApp("test.far1");
    return glyph && "pixels" in glyph ? glyph.pixels : undefined;
  };
  const entry = { icon: "far1", extra: {} } as unknown as DesktopEntry;
  shown.update(new Map([["test.far1", entry]]));
  await Bun.sleep(60);
  expect(picture()).toBeUndefined();
  dead.clear();
  // Nothing asks for it by itself.
  shown.update(new Map([["test.far1", entry]]));
  await Bun.sleep(10);
  expect(picture()).toBeUndefined();
  shown.starting("test.far1");
  await Bun.sleep(10);
  expect(picture()).toBe(pixels);
  shown.dispose();
  warn.mockRestore();
});
