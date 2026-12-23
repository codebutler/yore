import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLinuxClipboard } from "./clipboard.ts";

const folder = mkdtempSync(join(tmpdir(), "yore-clipboard-"));
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** A server whose clipboard holds `there`; a file stands in for the pipe. */
function fakeServer(there: Record<string, string>) {
  const pasted: string[] = [];
  const copied: string[][] = [];
  let files = 0;
  return {
    pasted,
    copied,
    copy(data: ReadonlyMap<string, Uint8Array>) {
      copied.push([...data.keys()]);
      for (const key of Object.keys(there)) Reflect.deleteProperty(there, key);
      for (const [type, bytes] of data) there[type] = new TextDecoder().decode(bytes);
    },
    clipboardTypes: () => Object.keys(there),
    paste(mime: string) {
      pasted.push(mime);
      const data = there[mime];
      if (data === undefined) return null;
      const path = join(folder, String(files++));
      writeFileSync(path, data, { flag: "w" });
      return openSync(path, "r");
    },
  };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

test("the desktop pastes what a program copied, in the best form there is", async () => {
  const server = fakeServer({
    STRING: "old",
    "text/plain;charset=utf-8": "héllo",
    "text/html": "<b>",
  });
  const clipboard = createLinuxClipboard(() => server);
  expect(clipboard.readText()).toBe("héllo");
  expect(await clipboard.host.readText()).toBe("héllo");
  expect(await clipboard.host.readRich?.()).toEqual({ text: "héllo", html: "<b>" });
  expect(await clipboard.host.readImage()).toBeNull();
});

test("what a program copied is still there once it is closed", async () => {
  const there: Record<string, string> = { "text/plain": "keep me", "text/html": "<i>", odd: "1" };
  const server = fakeServer(there);
  const clipboard = createLinuxClipboard(() => server);
  clipboard.copied(Object.keys(there));
  await settled();
  // It read the text once, whatever the names it goes by.
  expect(server.pasted).toEqual(["text/plain", "text/html"]);
  for (const key of Object.keys(there)) Reflect.deleteProperty(there, key);
  clipboard.copied(null);
  expect(clipboard.readText()).toBe("keep me");
  expect(there["text/html"]).toBe("<i>");
});

test("a password is not kept, and one copy replaces the other", async () => {
  const there: Record<string, string> = {
    "text/plain": "hunter2",
    "x-kde-passwordManagerHint": "secret",
  };
  const server = fakeServer(there);
  const clipboard = createLinuxClipboard(() => server);
  clipboard.copied(Object.keys(there));
  await settled();
  // No guest is given it either.
  expect(await clipboard.host.holdsSecret?.()).toBe(true);
  clipboard.copied(null);
  expect(server.pasted).toEqual([]);
  expect(server.copied).toEqual([]);

  // Cleared by a program: it does not come back when that leaves.
  const other = fakeServer({ "text/plain": "a" });
  const second = createLinuxClipboard(() => other);
  second.copied(["text/plain"]);
  await settled();
  second.copied([]);
  second.copied(null);
  expect(other.copied).toEqual([]);
});

test("a copied picture is one for other programs too", async () => {
  const server = fakeServer({});
  const clipboard = createLinuxClipboard(() => server);
  expect(await clipboard.host.writeImage(new Uint8Array([1, 2]))).toBe(true);
  expect(server.clipboardTypes()).toEqual(["image/png"]);
  expect(clipboard.writeText("x")).toBe(true);
  expect(server.clipboardTypes()).toContain("text/plain;charset=utf-8");
});

test("a copied secret is not kept, and leaves the clipboard after a while", async () => {
  for (const order of ["told after it", "told before it"]) {
    const server = fakeServer({ "text/plain": "hunter2" });
    const clipboard = createLinuxClipboard(() => server);
    if (order === "told before it") clipboard.forget(60);
    clipboard.copied(["text/plain"]);
    if (order === "told after it") clipboard.forget(60);
    await settled();
    // Its program ends: the desktop has nothing to offer in its place.
    clipboard.copied(null);
    expect(server.copied).toEqual([]);
  }
  const server = fakeServer({ "text/plain": "hunter2" });
  const clipboard = createLinuxClipboard(() => server);
  clipboard.copied(["text/plain"]);
  clipboard.forget(30);
  expect(clipboard.readText()).toBe("hunter2");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(server.clipboardTypes()).toEqual([]);
});

test("what is copied after a secret stays", async () => {
  const there: Record<string, string> = { "text/plain": "hunter2" };
  const server = fakeServer(there);
  const clipboard = createLinuxClipboard(() => server);
  clipboard.forget(40);
  clipboard.copied(["text/plain"]);
  there["text/plain"] = "mine";
  clipboard.copied(["text/plain"]);
  await new Promise((resolve) => setTimeout(resolve, 70));
  expect(clipboard.readText()).toBe("mine");
});
