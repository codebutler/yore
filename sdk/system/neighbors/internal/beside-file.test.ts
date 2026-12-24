import { describe, expect, test } from "bun:test";
import { memoryVfs } from "../../appletalk/internal/memory-vfs.fixture.ts";
import { BesideFile } from "./beside-file.ts";

const SHARE = "/Home/Shared";
const PATH = `${SHARE}/Work/Letter (incomplete).txt`;

async function setup() {
  const vfs = memoryVfs({ [`${SHARE}/Work/Letter.txt`]: "old", "/Home/Documents/Mine.txt": "" });
  const write = (path: string, text: string) =>
    vfs.write(path, { type: "file", blob: new Blob([text]), size: text.length });
  const made = await write(PATH, "");
  const beside = new BesideFile(vfs, SHARE, PATH, made.id ?? "", made);
  beside.wrote(await write(PATH, "new"));
  const text = async (path: string) => new TextDecoder().decode(await vfs.bytes(path));
  const hide = (path: string) => {
    const record = vfs.records.get(path);
    if (!record) throw new Error(`nothing at ${path}`);
    record.hidden = true;
  };
  return { vfs, write, beside, text, hide };
}

describe("the file beside one that stays open", () => {
  test("is the server's while it is as the server left it, and goes at the end", async () => {
    const { vfs, write, beside } = await setup();
    expect(await beside.isOurs()).toBe(true);
    beside.wrote(await write(PATH, "newer"));
    expect(await beside.isOurs()).toBe(true);
    expect((await beside.remove())?.path).toBe(PATH);
    expect(vfs.records.has(PATH)).toBe(false);
    expect(vfs.records.has(`${SHARE}/Work/Letter.txt`)).toBe(true);
    // Once more is no harm.
    expect(await beside.remove()).toBeNull();
  });

  test("is still the server's after a write to it broke off", async () => {
    const { write, beside } = await setup();
    const broken = beside.write(async () => {
      await write(PATH, "");
      throw new Error("the disk is full");
    });
    expect(await broken.catch(String)).toBe("Error: the disk is full");
    expect(await beside.isOurs()).toBe(true);
    await beside.write(() => write(PATH, "newer"));
    expect(await beside.isOurs()).toBe(true);
  });

  for (const [what, to] of [
    ["moved out of the share", "/Home/Documents/Letter (incomplete).txt"],
    ["moved to another folder of it", `${SHARE}/Letter (incomplete).txt`],
    ["renamed", `${SHARE}/Work/My letter.txt`],
  ] as const)
    test(`is the user's once it is ${what}`, async () => {
      const { vfs, beside, text } = await setup();
      await vfs.rename(PATH, to);
      expect(await beside.isOurs()).toBe(false);
      expect(await beside.remove()).toBeNull();
      expect(await text(to)).toBe("new");
    });

  test("is the user's once it is edited, also to the same length", async () => {
    const { write, beside, text } = await setup();
    await write(PATH, "own");
    expect(await beside.isOurs()).toBe(false);
    expect(await beside.remove()).toBeNull();
    expect(await text(PATH)).toBe("own");
  });

  for (const hidden of [PATH, `${SHARE}/Work`, SHARE])
    test(`is left alone once ${hidden} is hidden`, async () => {
      const { beside, text, hide } = await setup();
      hide(hidden);
      expect(await beside.isOurs()).toBe(false);
      expect(await beside.remove()).toBeNull();
      expect(await text(PATH)).toBe("new");
    });

  test("is not another file that has its name by now", async () => {
    const { vfs, write, beside, text } = await setup();
    await vfs.remove(PATH);
    await write(PATH, "new");
    expect(await beside.isOurs()).toBe(false);
    expect(await beside.remove()).toBeNull();
    expect(await text(PATH)).toBe("new");
  });
});
