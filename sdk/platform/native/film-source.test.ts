import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blobFile, createBlobAddress, fileBlobAt, noteBlobFile } from "../blob-files.ts";
import { filmLoader } from "./film-source.ts";

const folder = mkdtempSync(join(tmpdir(), "film-source-"));
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});
const load = filmLoader(() => Promise.resolve(new Uint8Array([1, 2])), folder);
const signal = new AbortController().signal;

test("a large file is played from where it is, and a small one from its bytes", async () => {
  const large = new Blob(["a disc full"]);
  noteBlobFile(large, "/run/large");
  const there = createBlobAddress(large);
  expect(await load(there.address, signal)).toMatchObject({
    film: "/run/large",
    sound: there.address,
  });
  there.release();
  expect(fileBlobAt(there.address)).toBeNull();
  const small = createBlobAddress(new Blob(["film"]));
  expect((await load(small.address, signal)).film).toEqual(new TextEncoder().encode("film"));
  small.release();
  expect((await load("intro.mp4", signal)).film).toEqual(new Uint8Array([1, 2]));
});

test("a film of the web is in a file while it is played", async () => {
  const server = Bun.serve({
    port: 0,
    fetch: (request) =>
      new URL(request.url).pathname === "/film"
        ? new Response("from the web")
        : new Response("", { status: 404 }),
  });
  try {
    const web = await load(`http://127.0.0.1:${String(server.port)}/film`, signal);
    const path = String(web.film);
    expect(readFileSync(path, "utf8")).toBe("from the web");
    const sound = fileBlobAt(web.sound);
    expect(sound && blobFile(sound)).toBe(path);
    await web.release();
    expect(existsSync(path)).toBe(false);
    const missing = load(`http://127.0.0.1:${String(server.port)}/none`, signal);
    expect(await missing.catch(String)).toContain("HTTP 404");
    expect(readdirSync(folder)).toEqual([]);
  } finally {
    await server.stop(true);
  }
});

test("a film of the web that is too large is refused with a sentence, and not kept", async () => {
  const small = filmLoader(() => Promise.resolve(new Uint8Array(0)), folder, 2000);
  const server = Bun.serve({
    port: 0,
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/said") return new Response(new Uint8Array(2001));
      // Nobody says how long it is, and it has no end.
      if (pathname === "/endless")
        return new Response(
          new ReadableStream<Uint8Array>({
            pull(stream) {
              stream.enqueue(new Uint8Array(900));
            },
          }),
        );
      return new Response(new Uint8Array(2000));
    },
  });
  try {
    const at = (path: string) => `http://127.0.0.1:${String(server.port)}/${path}`;
    for (const path of ["said", "endless"])
      expect(await small(at(path), signal).catch(String)).toBe(
        "Error: This film is larger than 2 KB, the most that is played from the web. " +
          "Download it, and play the file",
      );
    expect(readdirSync(folder)).toEqual([]);
    const fits = await small(at("fits"), signal);
    expect(readFileSync(String(fits.film)).length).toBe(2000);
    await fits.release();
  } finally {
    await server.stop(true);
  }
});

test("an address of the computer's own files is none", async () => {
  expect(await load("file:///etc/passwd", signal).catch(String)).toContain("file: address");
});
