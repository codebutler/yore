import { expect, test } from "bun:test";
import { mkdtemp, writeFile, rm, mkdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createExternalFileDrop, readDroppedFile } from "./external-file-drop.ts";

test("host files preserve names and exact empty/binary bytes; directory trees preserve hierarchy and reject symbolic links", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yore-file-drop-"));
  try {
    for (const [name, bytes] of [
      ["é.bin", new Uint8Array([0, 255, 17])],
      ["empty.txt", new Uint8Array()],
    ] as const) {
      const path = join(directory, name);
      await writeFile(path, bytes);
      const file = await readDroppedFile(path);
      expect(file.name).toBe(name);
      expect("bytes" in file && file.bytes).toEqual(bytes);
    }
    await mkdir(join(directory, "空"));
    const tree = await readDroppedFile(directory);
    expect("children" in tree && tree.children.map((child) => child.name).sort()).toEqual(
      ["empty.txt", "é.bin", "空"].sort(),
    );
    expect("children" in tree && tree.children.find((child) => child.name === "空")).toEqual({
      name: "空",
      children: [],
    });
    await symlink(directory, join(directory, "cycle"));
    await expect(readDroppedFile(directory)).rejects.toThrow("Symbolic links");
  } finally {
    await rm(directory, { recursive: true });
  }
});

test("retirement invalidates delivery and waits for every in-flight host read", async () => {
  let finish!: (value: Awaited<ReturnType<typeof readDroppedFile>>) => void;
  let delivered = false;
  let stopped = false;
  const drop = createExternalFileDrop({
    over: () => true,
    accept: () => () => {
      delivered = true;
      return true;
    },
    cancel() {},
    read: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    onError: (error) => {
      throw error;
    },
  });
  drop.event(13, 0, 0, "");
  drop.event(15, 12, 13, "/host/a");
  drop.event(16, 12, 13, "");
  const disposal = drop.dispose().then(() => {
    stopped = true;
  });
  await Promise.resolve();
  expect(stopped).toBe(false);
  finish({ name: "a", mime: "text/plain", bytes: new Uint8Array([7]) });
  await disposal;
  expect(stopped).toBe(true);
  expect(delivered).toBe(false);
});

test("a failed batch reports its original failure and never delivers a partial batch", async () => {
  let observed: unknown = "not reported";
  let reported!: () => void;
  const report = new Promise<void>((resolve) => {
    reported = resolve;
  });
  let delivered = false;
  const drop = createExternalFileDrop({
    over: () => true,
    accept: () => () => {
      delivered = true;
      return true;
    },
    cancel() {},
    async read(path) {
      if (path === "bad") throw undefined;
      return { name: path, mime: "text/plain", bytes: new Uint8Array() };
    },
    onError(error) {
      observed = error;
      reported();
    },
  });
  drop.event(13, 0, 0, "");
  drop.event(15, 12, 13, "good");
  drop.event(15, 12, 13, "bad");
  drop.event(16, 12, 13, "");
  await report;
  expect(observed).toBeUndefined();
  expect(delivered).toBe(false);
  await drop.dispose();
});

test("a throwing leave callback cannot abandon an in-flight read during retirement", async () => {
  let finish!: (file: Awaited<ReturnType<typeof readDroppedFile>>) => void;
  let retiring = false;
  let settled = false;
  const failure = new Error("leave failed");
  const drop = createExternalFileDrop({
    over: () => true,
    accept: () => () => {
      throw new Error("retired delivery");
    },
    cancel() {
      if (retiring) throw failure;
    },
    read: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    onError(error) {
      throw error;
    },
  });
  drop.event(13, 0, 0, "");
  drop.event(15, 0, 0, "file");
  drop.event(16, 0, 0, "");
  retiring = true;
  const stopped = drop.dispose().catch((error) => {
    settled = true;
    return error;
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  finish({ name: "file", mime: "application/octet-stream", bytes: new Uint8Array() });
  expect(await stopped).toBe(failure);
});
