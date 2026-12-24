import { expect, test } from "bun:test";
import { YoreError } from "../../../sdk/std/errors.ts";
import { MAX_PART_BYTES } from "../../../sdk/system/neighbors/internal/protocol.ts";
import type { NetFsProxyEntry } from "../../../sdk/system/neighbors/internal/proxy-vfs.ts";
import { neighborsVolume, type NeighborFiles } from "./volume.ts";

const BOB = "b".repeat(64);
const EVE = "e".repeat(64);
const text = new TextDecoder();

function setup(options: { old?: boolean; off?: boolean; bytes?: Uint8Array } = {}) {
  const bytes = options.bytes ?? new TextEncoder().encode("hello");
  const size = options.old ? {} : { size: bytes.length };
  const listings: Record<string, NetFsProxyEntry[]> = {
    "/": [
      { name: "Public", type: "folder", path: "/Public" },
      { name: "Work", type: "folder", path: "/Documents/Work" },
    ],
    "/Documents/Work": [
      { name: "a.bin", type: "file", path: "/Documents/Work/a.bin", modifiedAt: 5, ...size },
      { name: "Deep", type: "folder", path: "/Documents/Work/Deep" },
      { name: "elsewhere", type: "alias", path: "/Documents/Work/elsewhere" },
    ],
  };
  const parts: number[] = [];
  const written: [string, Record<string, unknown>][] = [];
  const files: NeighborFiles = {
    ownIdentity: () => null,
    getPeers: () => [
      { pubkey: BOB, hostname: "Bob's/PC" },
      { pubkey: EVE, hostname: ".." },
    ],
    list: (_pubkey, path) => {
      if (options.off) return Promise.reject(new YoreError(path, "EOFFLINE"));
      const listing = listings[path];
      return listing ? Promise.resolve(listing) : Promise.reject(new YoreError(path, "ENOENT"));
    },
    stat: () => Promise.resolve(null),
    read: () =>
      Promise.resolve({ name: "a.bin", type: "file", path: "", body: text.decode(bytes) }),
    readPart: (_pubkey, _path, at, count) => {
      parts.push(at);
      return Promise.resolve(options.old ? null : bytes.slice(at, at + count));
    },
    unusable: () => [
      {
        hostname: "Ann·cccc",
        pubkey: "c".repeat(64),
        label: "Needs a newer Yore",
        reason: "Update it, or reload its page.",
      },
    ],
    write: (_pubkey, path, record) => {
      written.push([path, record]);
      return Promise.resolve();
    },
  };
  return { volume: neighborsVolume(files), parts, written };
}

test("neighbors and their shares are folders, under names a file can have", async () => {
  const { volume } = setup();
  expect((await volume.list("/")).map((each) => each.name).sort()).toEqual([
    "-",
    "Ann·cccc",
    "Bob's-PC",
  ]);
  expect((await volume.list("/Bob's-PC")).map((each) => each.name)).toEqual(["Public", "Work"]);
  expect((await volume.list("/Bob's-PC/Work")).map((each) => each.name)).toEqual(["a.bin", "Deep"]);
  expect(await volume.stat("/Bob's-PC/Work")).toMatchObject({ folder: true, takesFiles: true });
  expect(await volume.stat("/Bob's-PC/Work/a.bin")).toMatchObject({ folder: false, size: 5 });
  expect(await volume.stat("/Bob's-PC/Work/none")).toBeNull();
  expect(await volume.stat("/Bob's-PC/None/x")).toBeNull();
  expect(await volume.stat("/Nobody")).toBeNull();
});

test("a neighbor that is here and does not share is an empty folder", async () => {
  const { volume } = setup({ off: true });
  expect(await volume.list("/Bob's-PC")).toEqual([]);
  expect(await volume.stat("/Bob's-PC/Work")).toBeNull();
});

test("a neighbor that cannot be used is a folder with the reason in it", async () => {
  const { volume } = setup();
  const note = "/Ann·cccc/Needs a newer Yore.txt";
  expect((await volume.list("/Ann·cccc")).map((each) => each.name)).toEqual([
    "Needs a newer Yore.txt",
  ]);
  const said = text.decode(await volume.read(note, 0, 100));
  expect(said).toBe("Update it, or reload its page.\n");
  expect(await volume.stat(note)).toMatchObject({ folder: false, size: said.length });
  expect(await volume.stat("/Ann·cccc")).toMatchObject({ folder: true });
  expect(await volume.stat("/Ann·cccc/Public")).toBeNull();
  const refused = await volume
    .create("/Ann·cccc/mine.txt", new Uint8Array(1))
    .then(() => null, String);
  expect(refused).toContain("ENOENT");
});

test("a file is read in parts, a little ahead of who reads on, each part once", async () => {
  const bytes = new Uint8Array(MAX_PART_BYTES * 6 + 10).map((_, i) => (i * 7) % 251);
  const { volume, parts } = setup({ bytes });
  const path = "/Bob's-PC/Work/a.bin";
  const whole = new Uint8Array(bytes.length);
  for (let at = 0; at < bytes.length; at += 100_000)
    whole.set(await volume.read(path, at, 100_000), at);
  expect(Bun.hash(whole)).toBe(Bun.hash(bytes));
  expect(parts).toEqual([0, 1, 2, 3, 4, 5, 6].map((index) => index * MAX_PART_BYTES));
  expect((await volume.read(path, bytes.length, 10)).length).toBe(0);
});

test("looking at the end of a file asks for that part only", async () => {
  const { volume, parts } = setup({ bytes: new Uint8Array(MAX_PART_BYTES * 9) });
  await volume.read("/Bob's-PC/Work/a.bin", MAX_PART_BYTES * 5 + 3, 10);
  expect(parts).toEqual([5 * MAX_PART_BYTES]);
});

test("a neighbor that gives files only whole does so, its length unknown", async () => {
  const { volume } = setup({ old: true });
  expect((await volume.stat("/Bob's-PC/Work/a.bin"))?.size).toBeNull();
  expect(text.decode(await volume.read("/Bob's-PC/Work/a.bin", 1, 3))).toBe("ell");
});

test("a new file goes into a shared folder, as text or as bytes", async () => {
  const { volume, written } = setup();
  await volume.create("/Bob's-PC/Work/n.txt", new TextEncoder().encode("hé"));
  await volume.create("/Bob's-PC/Work/n.png", new Uint8Array([0x89, 0x50, 0]));
  expect(written).toEqual([
    ["/Documents/Work/n.txt", { type: "page", body: "hé" }],
    ["/Documents/Work/n.png", { type: "file", body: "data:application/octet-stream;base64,iVAA" }],
  ]);
  for (const path of ["/Bob's-PC/Work/Deep/x", "/Bob's-PC/x"])
    expect(volume.create(path, new Uint8Array(1))).rejects.toMatchObject({
      code: expect.stringMatching(/^(EROFS|ENOENT)$/) as unknown,
    });
  expect(
    volume.create("/Bob's-PC/Work/big", new Uint8Array(1024 * 1024).fill(0xff)),
  ).rejects.toMatchObject({ code: "EFBIG" });
});
