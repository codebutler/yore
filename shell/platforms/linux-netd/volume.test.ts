import { expect, test } from "bun:test";
import { YoreError } from "../../../sdk/std/errors.ts";
import type { WrittenFile } from "../../../sdk/platform/native/linux/fuse/server.ts";
import type { ThumbnailAsk } from "../../../sdk/system/files/internal/file-thumbnail.ts";
import type { PutFile } from "../../../sdk/system/neighbors/internal/client.ts";
import { MAX_PART_BYTES } from "../../../sdk/system/neighbors/internal/protocol.ts";
import type { NetFsProxyEntry } from "../../../sdk/system/neighbors/internal/proxy-vfs.ts";
import { neighborsVolume, type NeighborFiles } from "./volume.ts";

const BOB = "b".repeat(64);
const EVE = "e".repeat(64);
const text = new TextDecoder();
const codeOf = (asked: Promise<unknown>) =>
  asked.then(
    () => "",
    (error: unknown) => String((error as { code?: unknown }).code),
  );
const MB = 1024 * 1024;
/** A file as a program wrote it. */
const fileOf = (bytes: Uint8Array<ArrayBuffer>): WrittenFile => ({
  length: bytes.length,
  read: (at, count) => Promise.resolve(bytes.slice(at, at + count)),
});

function setup(
  options: { old?: boolean; off?: boolean; bytes?: Uint8Array; breaksAt?: number } = {},
) {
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
  const asked: [string, string, Omit<ThumbnailAsk, "signal">][] = [];
  const sent = { file: null as PutFile | null, bytes: [] as number[], ended: "" };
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
    thumbnail(pubkey, path, { signal: _, ...ask }) {
      asked.push([pubkey, path, ask]);
      return Promise.resolve(new Blob(["small"]));
    },
    openPut(_pubkey, _path, file) {
      if (options.old) return Promise.resolve(null);
      sent.file = file;
      return Promise.resolve({
        piece(at, piece) {
          expect(at).toBe(sent.bytes.reduce((sum, length) => sum + length, 0));
          if (at === options.breaksAt) return Promise.reject(new YoreError("gone", "EOFFLINE"));
          sent.bytes.push(piece.length);
          return Promise.resolve();
        },
        end(size) {
          sent.ended = "whole";
          return Promise.resolve(size);
        },
        drop() {
          sent.ended = "dropped";
          return Promise.resolve();
        },
      });
    },
  };
  return { volume: neighborsVolume(files), parts, written, sent, asked };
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
    .create("/Ann·cccc/mine.txt", fileOf(new Uint8Array(1)))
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
  const words = (said: string) => fileOf(new TextEncoder().encode(said));
  await volume.create("/Bob's-PC/Work/n.txt", words("hé"));
  await volume.create("/Bob's-PC/Work/n.png", fileOf(new Uint8Array([0x89, 0x50, 0])));
  await volume.create("/Bob's-PC/Work/address.txt", words("data:,a"));
  expect(written).toEqual([
    ["/Documents/Work/n.txt", { type: "page", body: "hé" }],
    ["/Documents/Work/n.png", { type: "file", body: "data:application/octet-stream;base64,iVAA" }],
    [
      "/Documents/Work/address.txt",
      { type: "file", body: "data:application/octet-stream;base64,ZGF0YTosYQ==" },
    ],
  ]);
  for (const path of ["/Bob's-PC/Work/Deep/x", "/Bob's-PC/x"])
    expect(await codeOf(volume.create(path, fileOf(new Uint8Array(1))))).toMatch(
      /^(EROFS|ENOENT)$/,
    );
});

test("a file that does not go in one request goes in pieces", async () => {
  const bytes = setup();
  await bytes.volume.create("/Bob's-PC/Work/film.mp4", fileOf(new Uint8Array(3 * MB).fill(0xff)));
  expect(bytes.sent).toEqual({
    file: { type: "file", mime: "video/mp4", size: 3 * MB },
    bytes: [MB, MB, MB],
    ended: "whole",
  });
  expect(bytes.written).toEqual([]);
  // Two bytes a sign, and one of them on both sides of a piece's end.
  const words = setup();
  const long = new TextEncoder().encode(`a${"é".repeat(MB)}`);
  await words.volume.create("/Bob's-PC/Work/book.txt", fileOf(long));
  expect(words.sent).toMatchObject({ file: { type: "page", text: true }, ended: "whole" });
});

test("a file that breaks off is given up, and its program hears of it", async () => {
  const { volume, sent } = setup({ breaksAt: MB });
  const film = fileOf(new Uint8Array(3 * MB));
  expect(await codeOf(volume.create("/Bob's-PC/Work/film.mp4", film))).toBe("EOFFLINE");
  expect(sent.ended).toBe("dropped");
  // A Yore from before pieces takes no more than one request.
  const { volume: older } = setup({ old: true });
  expect(await codeOf(older.create("/Bob's-PC/Work/film.mp4", film))).toBe("EFBIG");
});

test("a picture of a file is asked of its owner, by their name for it, and nothing is read", async () => {
  const { volume, asked, parts } = setup();
  const { signal } = new AbortController();
  const picture = await volume.picture("/Bob's-PC/Work/a.bin", 32, signal);
  expect(await picture?.text()).toBe("small");
  expect(asked).toEqual([
    [BOB, "/Documents/Work/a.bin", { type: "file", modifiedAt: 5, size: 5, px: 32 }],
  ]);
  for (const none of ["/", "/Bob's-PC", "/Bob's-PC/Work", "/Bob's-PC/Work/Deep"])
    expect(await volume.picture(none, 32, signal)).toBeNull();
  expect(await volume.picture("/Ann·cccc/Needs a newer Yore.txt", 32, signal)).toBeNull();
  expect(await volume.picture("/Bob's-PC/Work/none", 32, signal)).toBeNull();
  expect(asked).toHaveLength(1);
  expect(parts).toEqual([]);
});
