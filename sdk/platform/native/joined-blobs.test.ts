import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, openAsBlob, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isJoinable, joinableBlob } from "../../std/joinable-blob.ts";
import { checkJoinedBlobs } from "./joined-blobs.ts";

const own = { Blob: globalThis.Blob, File: globalThis.File };
const folder = mkdtempSync(join(tmpdir(), "yore-joined-"));
const path = join(folder, "file");
beforeAll(() => {
  writeFileSync(path, "abcde");
  checkJoinedBlobs();
});
afterAll(() => {
  Object.assign(globalThis, own);
  rmSync(folder, { recursive: true, force: true });
});

test("a Blob keeps all its parts, or is not made", async () => {
  const file = await openAsBlob(path);
  // A Bun that has learnt it makes the whole one.
  const text = await (async () => new Blob(["x", file.slice(0, 5), "y"]).text())().catch(String);
  expect(["xabcdey", expect.stringContaining("EIO")]).toContainEqual(text);
  expect(await new Blob([file]).text()).toBe("abcde");
  expect(new Blob(["x", new Uint8Array(2), new Blob(["é"])]).size).toBe(5);
  expect(new Blob(["x"]) instanceof Blob).toBe(true);
  expect((await new Response("x").blob()) instanceof Blob).toBe(true);
});

test("a file's Blob can be a part once it is asked for", async () => {
  const part = await joinableBlob(await openAsBlob(path, { type: "text/plain" }));
  expect(isJoinable(part)).toBe(true);
  expect(part.type).toContain("text/plain");
  expect(await new Blob([part.slice(0, 3), "-", part.slice(3)]).text()).toBe("abc-de");
  const held = new Blob(["held"]);
  expect(await joinableBlob(held)).toBe(held);
});
