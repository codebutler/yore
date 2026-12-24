import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OpenWays } from "../../../sdk/platform/native/linux/fuse/files.ts";
import { readTime, type Pipes } from "./mtp-client.ts";
import { openMtpDevice } from "./mtp.ts";

const scratches: string[] = [];
afterEach(() => {
  for (const each of scratches.splice(0)) rmSync(each, { recursive: true, force: true });
});
const signal = new AbortController().signal;
const FOLDER = 0x3001;

interface Thing {
  readonly storage: number;
  readonly parent: number;
  name: string;
  readonly isFolder: boolean;
  bytes: Uint8Array;
}

/** A phone, as far as these questions go. */
function phone(storages: readonly string[], can: readonly number[]) {
  const things = new Map<number, Thing>();
  let next = 1;
  const add = (thing: Partial<Thing> & { name: string }) => {
    things.set(next, {
      storage: 0x10001,
      parent: 0,
      isFolder: false,
      bytes: new Uint8Array(0),
      ...thing,
    });
    return next++;
  };
  const unitsOf = (value: string) =>
    Array.from({ length: value.length }, (_, at) => value.charCodeAt(at));
  const u16 = (value: number) => [value & 255, (value >> 8) & 255];
  const u32 = (value: number) => [...u16(value & 0xffff), ...u16(value >>> 16)];
  const u64 = (value: number) => [...u32(value), ...u32(0)];
  const text = (value: string) =>
    value ? [value.length + 1, ...unitsOf(value).flatMap(u16), 0, 0] : [0];
  const many = (values: readonly number[], as: (value: number) => number[]) => [
    ...u32(values.length),
    ...values.flatMap(as),
  ];
  const asked: number[] = [];
  /** Handles it says there are, and tells nothing of. */
  const secret = new Set<number>();
  /** Files are not taken. */
  const mood = { isFull: false };
  let pending = 0;
  const answer = (code: number, says: number[], data: Uint8Array | null) => {
    asked.push(code);
    const [a = 0, b = 0, c = 0] = says;
    const view = data && new DataView(data.buffer, data.byteOffset, data.length);
    const readText = (at: number) =>
      Array.from({ length: Math.max(0, (data?.[at] ?? 0) - 1) }, (_, i) =>
        String.fromCharCode(view?.getUint16(at + 1 + 2 * i, true) ?? 0),
      ).join("");
    const thing = things.get(a);
    const OK = 0x2001;
    switch (code) {
      case 0x1001:
        return {
          code: OK,
          data: [...u16(100), ...u32(6), ...u16(100), 0, ...u16(0), ...many(can, u16)],
        };
      case 0x1004:
        return {
          code: OK,
          data: many(
            storages.map((_, i) => 0x10001 + (i << 16)),
            u32,
          ),
        };
      case 0x1005:
        return {
          code: OK,
          data: [...u16(3), ...u16(2), ...u16(0), ...u64(1000), ...u64(400), ...u32(0)].concat(
            text(storages[(a >> 16) - 1] ?? ""),
            text(""),
          ),
        };
      case 0x1007:
        return {
          code: OK,
          data: many(
            [...things]
              .filter(
                ([, each]) => each.storage === a && each.parent === (c === 0xffffffff ? 0 : c),
              )
              .map(([handle]) => handle),
            u32,
          ),
        };
      case 0x1008:
        if (!thing || secret.has(a)) return { code: 0x2009 };
        return {
          code: OK,
          data: [
            ...u32(thing.storage),
            ...u16(thing.isFolder ? FOLDER : 0x3801),
            ...u16(0),
            ...u32(thing.bytes.length),
            ...Array<number>(2 + 24 + 14).fill(0),
            ...text(thing.name),
            ...text(""),
            ...text("20240131T101112"),
            0,
          ],
        };
      case 0x1009:
        return thing ? { code: OK, data: [...thing.bytes] } : { code: 0x2009 };
      case 0x101b:
        return thing ? { code: OK, data: [...thing.bytes.subarray(b, b + c)] } : { code: 0x2009 };
      case 0x100b:
        return { code: things.delete(a) ? OK : 0x2009 };
      case 0x100c:
        pending = add({
          storage: a,
          parent: b === 0xffffffff ? 0 : b,
          name: readText(52),
          isFolder: view?.getUint16(4, true) === FOLDER,
        });
        return { code: OK, says: [a, b, pending] };
      case 0x100d: {
        if (mood.isFull) return { code: 0x200c };
        const made = things.get(pending);
        if (made && data) made.bytes = data.slice();
        return { code: OK };
      }
      case 0x9804:
        if (thing) thing.name = readText(0);
        return { code: OK };
      default:
        return { code: OK };
    }
  };
  const pipes = (): Pipes => {
    let held: number[] = [];
    let command: { code: number; id: number; says: number[] } | null = null;
    const made: Pipes = {
      onData: null,
      onClose: null,
      send(piece, ends) {
        held.push(...piece);
        if (!ends) return Promise.resolve();
        const message = Uint8Array.from(held);
        held = [];
        const view = new DataView(message.buffer);
        expect(view.getUint32(0, true)).toBe(message.length);
        const [type, code, id] = [
          view.getUint16(4, true),
          view.getUint16(6, true),
          view.getUint32(8, true),
        ];
        if (type === 1)
          command = {
            code,
            id,
            says: Array.from({ length: (message.length - 12) / 4 }, (_, i) =>
              view.getUint32(12 + 4 * i, true),
            ),
          };
        // Those that are followed by bytes wait for them.
        if (type === 1 && [0x100c, 0x100d, 0x9804].includes(code)) return Promise.resolve();
        const said: { code: number; data?: number[]; says?: number[] } = answer(
          code,
          command?.says ?? [],
          type === 2 ? message.subarray(12) : null,
        );
        const out = [
          ...(said.data
            ? [...u32(12 + said.data.length), ...u16(2), ...u16(code), ...u32(id)]
            : []),
          ...(said.data ?? []),
          ...u32(12 + 4 * (said.says?.length ?? 0)),
          ...u16(3),
          ...u16(said.code),
          ...u32(id),
          ...(said.says ?? []).flatMap(u32),
        ];
        // In pieces that end anywhere.
        queueMicrotask(() => {
          for (let at = 0; at < out.length; at += 7)
            made.onData?.(Uint8Array.from(out.slice(at, at + 7)));
        });
        return Promise.resolve();
      },
      close() {},
    };
    return made;
  };
  const scratch = mkdtempSync(join(tmpdir(), "yore-mtp-"));
  scratches.push(scratch);
  const unsent: string[] = [];
  const device = openMtpDevice(
    pipes,
    scratch,
    (_path, name) => {
      unsent.push(readFileSync(name, "utf8"));
      return Promise.resolve();
    },
    () => {},
  );
  return { add, things, asked, secret, mood, unsent, ...device };
}
const ALL = [0x100b, 0x100c, 0x100d, 0x101b, 0x9804];
const bytes = (text: string) => new TextEncoder().encode(text);
const NEW: OpenWays = { read: false, write: true, create: "new" };

test("a camera's one storage is its top, and is read a part at a time", async () => {
  const camera = phone(["SD"], [0x101b]);
  const { add, volume } = camera;
  const folder = add({ name: "DCIM", isFolder: true });
  add({ name: "A.JPG", parent: folder, bytes: bytes("hello there") });
  add({ name: "A.JPG", parent: folder, bytes: bytes("two") });
  await camera.check();
  expect(await volume.list("/", signal)).toMatchObject([{ name: "DCIM", kind: "folder" }]);
  expect(await volume.list("/DCIM", signal)).toMatchObject([
    {
      name: "A.JPG",
      size: 11,
      readOnly: true,
      modifiedAt: new Date(2024, 0, 31, 10, 11, 12).getTime(),
    },
    { name: "A (2).JPG", size: 3 },
  ]);
  const file = await volume.open("/DCIM/A.JPG", { read: true, write: false }, signal);
  expect(new TextDecoder().decode(await file.read(6, 100, signal))).toBe("there");
  expect(await file.read(11, 5, signal)).toHaveLength(0);
  // Less than the camera says there is: no end of a file.
  const [first] = [...camera.things.values()].filter(({ name }) => name === "A.JPG");
  if (first) first.bytes = bytes("hello");
  expect(file.read(5, 6, signal)).rejects.toMatchObject({ code: "EIO" });
  expect(await volume.stat("/DCIM/B.JPG", signal)).toBeNull();
  // It cannot take any.
  expect(volume.open("/x", NEW, signal)).rejects.toMatchObject({ code: "EROFS" });
});

test("one that gives whole files only is read all the same", async () => {
  const { add, volume, asked } = phone(["SD"], []);
  add({ name: "a", bytes: bytes("0123456789") });
  const file = await volume.open("/a", { read: true, write: false }, signal);
  expect(new TextDecoder().decode(await file.read(3, 4, signal))).toBe("3456");
  await file.read(0, 4, signal);
  await file.close(signal);
  expect(asked.filter((code) => code === 0x1009)).toHaveLength(1);
});

test("a file goes on to a phone when it is closed, under its last name, and what was there stays", async () => {
  const { add, volume, things } = phone(["Phone", "Card"], ALL);
  add({ name: "mine.txt", bytes: bytes("old") });
  expect((await volume.list("/", signal)).map((each) => each.name)).toEqual(["Phone", "Card"]);
  await volume.makeFolder("/Phone/Music", signal);
  const file = await volume.open("/Phone/Music/.x.part", NEW, signal);
  await file.write(0, bytes("song"), signal);
  // Seen before the phone has it.
  expect(await volume.stat("/Phone/Music/.x.part", signal)).toMatchObject({ kind: "file" });
  expect((await volume.list("/Phone/Music", signal)).map((each) => each.name)).toEqual([".x.part"]);
  await file.settle?.(false, signal);
  await file.close(signal);
  await volume.rename("/Phone/Music/.x.part", "/Phone/Music/x.mp3", false, signal);
  const sent = [...things.values()].find((each) => each.name === "x.mp3");
  expect(sent && new TextDecoder().decode(sent.bytes)).toBe("song");
  // An empty one, too.
  await (await volume.open("/Phone/empty", NEW, signal)).close(signal);
  expect(await volume.stat("/Phone/empty", signal)).toMatchObject({ size: 0 });

  const theirs = { code: "EACCES" };
  expect(volume.remove("/Phone/mine.txt", signal)).rejects.toMatchObject(theirs);
  expect(volume.open("/Phone/mine.txt", { read: true, write: true }, signal)).rejects.toMatchObject(
    theirs,
  );
  expect(volume.rename("/Phone/empty", "/Phone/mine.txt", true, signal)).rejects.toMatchObject(
    theirs,
  );
  await volume.remove("/Phone/empty", signal);
  expect(await volume.stat("/Phone/empty", signal)).toBeNull();
});

test("a file that is sent again takes the first one's place only when it is there", async () => {
  const { volume, things, mood, unsent } = phone(["Phone"], ALL);
  const save = async (text: string) => {
    const file = await volume.open("/a.txt", { read: false, write: true, create: "any" }, signal);
    await file.resize(0, signal);
    await file.write(0, bytes(text), signal);
    await file.close(signal);
  };
  const onPhone = () =>
    Array.from(things.values(), (each) => [each.name, new TextDecoder().decode(each.bytes)]);
  await save("one");
  await save("two");
  expect(onPhone()).toEqual([["a.txt", "two"]]);
  mood.isFull = true;
  expect(save("three")).rejects.toThrow();
  expect(onPhone()).toEqual([["a.txt", "two"]]);
  expect(unsent).toEqual(["three"]);
});

test("a file takes another's place on a phone, which then has only the one", async () => {
  const { volume, things } = phone(["Phone"], ALL);
  for (const [name, text] of [
    ["/a.txt", "old"],
    ["/.a.part", "newer"],
  ] as const) {
    const file = await volume.open(name, NEW, signal);
    await file.write(0, bytes(text), signal);
    await file.close(signal);
  }
  await volume.rename("/.a.part", "/a.txt", true, signal);
  expect(
    Array.from(things.values(), (each) => [each.name, new TextDecoder().decode(each.bytes)]),
  ).toEqual([["a.txt", "newer"]]);
});

test("a folder with something in it that the phone tells nothing of is not deleted", async () => {
  const { add, volume, things, secret } = phone(["Phone"], ALL);
  await volume.makeFolder("/mine", signal);
  const [folder = 0] = things.keys();
  secret.add(add({ name: "x", parent: folder }));
  expect(await volume.list("/mine", signal)).toEqual([]);
  expect(volume.removeFolder("/mine", signal)).rejects.toMatchObject({ code: "ENOTEMPTY" });
  expect(things.size).toBe(2);
});

test("a phone that is locked says what to do", () => {
  expect(phone([], ALL).check()).rejects.toThrow("Unlock the device");
});

test("the time a device says", () => {
  expect(readTime("20240131T235959Z")).toBe(Date.UTC(2024, 0, 31, 23, 59, 59));
  expect(readTime("20240131T235959.5-0130")).toBe(Date.UTC(2024, 1, 1, 1, 29, 59));
  expect(readTime("yesterday")).toBe(0);
});
