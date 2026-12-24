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

const HINT = "x-kde-passwordManagerHint";

test("a copied secret leaves the clipboard after a while", async () => {
  for (const order of ["told after it", "told before it", "told before word of it"]) {
    const there: Record<string, string> = {};
    const server = fakeServer(there);
    const clipboard = createLinuxClipboard(() => server);
    if (order === "told before it") clipboard.forget(30);
    Object.assign(there, { "text/plain": "hunter2", [HINT]: "secret" });
    if (order === "told before word of it") clipboard.forget(30);
    clipboard.copied(Object.keys(there));
    if (order === "told after it") clipboard.forget(30);
    expect(clipboard.readText()).toBe("hunter2");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(server.clipboardTypes()).toEqual([]);
  }
});

test("only a secret is ever cleared, and what is copied after one stays", async () => {
  const after = async (first: Record<string, string>, then?: Record<string, string>) => {
    const there = { ...first };
    const server = fakeServer(there);
    const clipboard = createLinuxClipboard(() => server);
    clipboard.copied(Object.keys(there));
    clipboard.forget(30);
    if (then) {
      // At once: well within the time that word of the secret may take.
      Reflect.deleteProperty(there, HINT);
      Object.assign(there, then);
      clipboard.copied(Object.keys(there));
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
    // It is kept as anything is, for when its program leaves.
    clipboard.copied(null);
    return clipboard.readText();
  };
  expect(await after({ "text/plain": "hunter2", [HINT]: "secret" }, { "text/plain": "mine" })).toBe(
    "mine",
  );
  expect(await after({ "text/plain": "another's" })).toBe("another's");
});

test("a copied text is told of once, and neither a password nor what was brought", async () => {
  const server = fakeServer({ "text/plain": "one" });
  const clipboard = createLinuxClipboard(() => server);
  const heard: (string | null)[] = [];
  const stop = clipboard.onText((text) => {
    void text.then((copied) => heard.push(copied));
  });
  clipboard.copied(["text/plain"]);
  await settled();
  clipboard.writeText("two");
  clipboard.bring("from afar");
  await clipboard.host.writeText("three");
  await settled();
  expect(heard).toEqual(["one", "two", "three"]);
  expect(clipboard.readText()).toBe("three");
  clipboard.copied(["text/plain", "x-kde-passwordManagerHint"]);
  await settled();
  expect(heard).toHaveLength(3);
  stop();
  clipboard.writeText("four");
  await settled();
  expect(heard).toHaveLength(3);
});
