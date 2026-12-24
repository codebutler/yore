import { afterAll, expect, test } from "bun:test";
import { lstatSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { documentOnMac } from "./mac.ts";
import { cut, fetchSystem, installedSystem, makeMac, readSeed } from "./system.ts";

const at = realpathSync(mkdtempSync(join(tmpdir(), "yore-champagne-")));
afterAll(() => {
  rmSync(at, { recursive: true });
});

/** An image in pieces, as the fork's pack-image.mjs makes it. */
function packed(image: Uint8Array, piece: number): Uint8Array {
  const parts: Uint8Array[] = [];
  for (let n = 0; n < image.length; n += piece)
    parts.push(deflateSync(image.subarray(n, n + piece)));
  const head = new DataView(new ArrayBuffer(64 + parts.length * 12));
  new Uint8Array(head.buffer).set(new TextEncoder().encode("CHPIECE1"));
  head.setUint32(8, piece, true);
  head.setUint32(12, parts.length, true);
  head.setBigUint64(16, BigInt(image.length), true);
  let start = head.byteLength;
  for (const [n, part] of parts.entries()) {
    head.setBigUint64(64 + n * 12, BigInt(start), true);
    head.setUint32(64 + n * 12 + 8, part.length, true);
    start += part.length;
  }
  return Buffer.concat([new Uint8Array(head.buffer), ...parts]);
}

const seed = JSON.stringify([
  ["/private", 0o755, 1_000_000_000_000, null],
  ["/private/hosts", 0o600, 1_000_000_000_000, Buffer.from("localhost").toString("base64")],
  ["/etc", 0o777, 1_000_000_000_000, { link: "private" }],
]);

test("the system is put together, and goes on after a connection that ended", async () => {
  const image = new Uint8Array(1000).map((_, n) => (n * 7) % 251);
  const file = packed(image, 64);
  const folder = join(at, "System");
  const asked: string[] = [];
  let cuts = 1;
  const get = (url: string, { headers }: RequestInit) => {
    if (url === "seed") return Promise.resolve(new Response(seed));
    const range = new Headers(headers).get("Range") ?? "";
    asked.push(range);
    const [from = 0, to = 0] = range.replace("bytes=", "").split("-").map(Number);
    let body = file.slice(from, to + 1);
    if (to === file.length - 1 && cuts-- > 0) body = body.slice(0, body.length / 2);
    return Promise.resolve(new Response(body, { status: 206 }));
  };
  const parts: number[] = [];
  expect(await installedSystem(folder)).toBeNull();
  await fetchSystem(
    {
      version: "1",
      url: "image",
      bytes: file.length,
      sha256: "",
      hints: null,
      seed: "seed",
      cache: "champagne-root-1",
    },
    folder,
    { signal: new AbortController().signal, get, progress: (part) => parts.push(part) },
  );
  const system = await installedSystem(folder);
  expect(new Uint8Array(readFileSync(system?.image ?? ""))).toEqual(image);
  // No piece twice.
  expect(asked.length).toBe(4);
  expect(parts.length).toBe(16);
  expect(parts.at(-1)).toBe(1);
}, 20_000);

test("what comes is cut where a piece ends", async () => {
  async function* coming() {
    await Promise.resolve();
    yield new Uint8Array([1, 2, 3]);
    yield new Uint8Array([4, 5, 6]);
  }
  const all: number[][] = [];
  for await (const part of cut(coming(), [2, 3, 1])) all.push([...part]);
  expect(all).toEqual([[1, 2], [3, 4, 5], [6]]);
  const short = cut(coming(), [2, 5]);
  await short.next();
  expect(await short.next().then(() => "", String)).toContain("connection");
});

test("a new Mac has the disk it is given, once", async () => {
  const [path, mac] = [join(at, "seed.json"), join(at, "Macs", "textedit")];
  await writeFile(path, seed);
  await makeMac(mac, path);
  expect(readFileSync(join(mac, "private/hosts"), "utf8")).toBe("localhost");
  expect(lstatSync(join(mac, "private/hosts")).mode & 0o777).toBe(0o600);
  expect(lstatSync(join(mac, "private")).mtimeMs).toBe(1_000_000_000_000);
  expect(readlinkSync(join(mac, "etc"))).toBe("private");
  await writeFile(join(mac, "private/hosts"), "changed");
  await makeMac(mac, path);
  expect(readFileSync(join(mac, "private/hosts"), "utf8")).toBe("changed");
});

test("nothing of a disk is written through a link or outside of it", () => {
  const link = ["/out", 0o777, 0, { link: "/home" }];
  expect(() => readSeed(JSON.stringify([link, ["/out/file", 0o600, 0, ""]]))).toThrow();
  expect(() => readSeed(JSON.stringify([["/../file", 0o600, 0, ""]]))).toThrow();
  expect(() => readSeed(JSON.stringify([["/a/b", 0o600, 0, ""]]))).toThrow();
  const file = ["/out", 0o600, 0, ""];
  const folder = ["/out", 0o755, 0, null];
  for (const twice of [
    [link, file],
    [link, folder, ["/out/file", 0o600, 0, ""]],
    [folder, link, ["/out/file", 0o600, 0, ""]],
    [file, file],
  ])
    expect(() => readSeed(JSON.stringify(twice))).toThrow();
  expect(readSeed(seed).length).toBe(3);
});

test("a document from outside the given folders is there alone, and only to read", () => {
  const given = [{ path: "/home/ann/Documents", empty: ["/home/ann/Documents/dotfiles"] }];
  const where = (path: string) => documentOnMac(path, "/home/ann", given);
  expect(where("/home/ann/Documents/Letters/a.rtf")).toEqual({
    at: "/Volumes/Home/Documents/Letters/a.rtf",
    isAlone: false,
  });
  for (const path of [
    "/home/ann/.notes.txt",
    "/home/ann/.config/notes.txt",
    "/home/ann/Documents/dotfiles/notes.txt",
    "/tmp/notes.txt",
    "/home/notes.txt",
    "/run/media/ann/STICK/notes.txt",
  ])
    expect(where(path)).toEqual({ at: "/Volumes/Document/notes.txt", isAlone: true });
});
