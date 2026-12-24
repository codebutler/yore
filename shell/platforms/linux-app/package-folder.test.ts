import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageFilePath, packageFolder } from "./package-folder.ts";

const content = new Uint8Array(300_000).map((_, i) => i % 251);
const sha256 = createHash("sha256").update(content).digest("hex");
let sent = content;
const ranges: (string | null)[] = [];
const server = Bun.serve({
  port: 0,
  fetch(request) {
    const range = request.headers.get("range");
    ranges.push(range);
    const from = Number(/^bytes=(\d+)-$/.exec(range ?? "")?.[1] ?? 0);
    return new Response(sent.slice(from), { status: range ? 206 : 200 });
  },
});
let folder: string;
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "yore-package-folder-"));
});
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
  void server.stop(true);
});

const file = (key: string) => ({
  key,
  url: `http://127.0.0.1:${String(server.port)}/${key}`,
  scope: "models",
  bytes: content.length,
  sha256,
});
const options = () => {
  const loaded: number[] = [];
  return {
    loaded,
    fetchImpl: fetch,
    signal: new AbortController().signal,
    onProgress: (bytes: number) => {
      loaded.push(bytes);
    },
  };
};

test("a file has its name once it is whole and right", async () => {
  const store = packageFolder(folder);
  const how = options();
  expect(await store.has("models", "a.gguf")).toBe(false);
  await store.fetchInto?.(file("a.gguf"), how);
  expect(how.loaded.at(-1)).toBe(content.length);
  expect(new Uint8Array(readFileSync(packageFilePath(folder, "models", "a.gguf")))).toEqual(
    content,
  );
  expect(readdirSync(join(folder, "models"))).toEqual(["a.gguf"]);
  expect(await store.delete("models", "a.gguf")).toBe(true);
  expect(await store.delete("models", "a.gguf")).toBe(false);
});

test("a download that was cut off goes on where it stopped", async () => {
  mkdirSync(join(folder, "models"), { recursive: true });
  const part = join(folder, "models", `b.gguf.${sha256.slice(0, 12)}.part`);
  writeFileSync(part, content.slice(0, 100_000));
  ranges.length = 0;
  await packageFolder(folder).fetchInto?.(file("b.gguf"), options());
  expect(ranges).toEqual(["bytes=100000-"]);
  expect(readFileSync(packageFilePath(folder, "models", "b.gguf")).length).toBe(content.length);
});

test("a file that is another than was asked for is not kept", async () => {
  sent = content.map((byte) => byte ^ 1);
  try {
    const store = packageFolder(folder);
    await expect(store.fetchInto?.(file("c.gguf"), options())).rejects.toThrow("checksum");
    expect(await store.has("models", "c.gguf")).toBe(false);
    // Nor is it gone on with the next time.
    sent = content;
    await store.fetchInto?.(file("c.gguf"), options());
    expect(await store.has("models", "c.gguf")).toBe(true);
  } finally {
    sent = content;
  }
});

test("a receipt is read back, and a key's slashes make no folders", async () => {
  const store = packageFolder(folder);
  const key = "https://packages.pc.internal/butler/receipt.json";
  await store.put("pc/package-receipts", key, new Blob(['{"version":1}']));
  expect(await (await store.read("pc/package-receipts", key))?.text()).toBe('{"version":1}');
  expect(await store.read("pc/package-receipts", "none")).toBeNull();
});
