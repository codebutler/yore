import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { YoreError } from "../../../sdk/std/errors.ts";
import { copyInto, keepLeft, leftIn, stageFiles } from "./staged.ts";

const signal = new AbortController().signal;
const bytes = (text: string) => new TextEncoder().encode(text);
const quiet = spyOn(console, "warn").mockImplementation(() => {});
const made: string[] = [];
const temporary = () => {
  const folder = mkdtempSync(join(tmpdir(), "yore-staged-"));
  made.push(folder);
  return folder;
};
afterEach(() => {
  quiet.mockClear();
  for (const each of made.splice(0)) rmSync(each, { recursive: true, force: true });
});

/** Files for a server that takes them, or does not. */
function stage(options: { takes: boolean; keeps?: boolean; onLoad?: (file: FileHandle) => void }) {
  const scratch = temporary();
  const server = new Map<string, string>();
  const files = stageFiles({
    scratch,
    load(_path, file) {
      options.onLoad?.(file);
      return Promise.resolve(0);
    },
    send(path, { name }) {
      if (!options.takes) return Promise.reject(new YoreError("gone", "EHOSTUNREACH"));
      server.set(path, readFileSync(name, "utf8"));
      return Promise.resolve();
    },
    keepUnsent: () =>
      options.keeps === false ? Promise.reject(new Error("full")) : Promise.resolve(),
  });
  /** What the next start finds. */
  const nextStart = async (keeps = true) => {
    const kept: Record<string, string> = {};
    await keepLeft(scratch, leftIn(scratch), (path, name) => {
      if (!keeps) return Promise.reject(new Error("full"));
      kept[path] = readFileSync(name, "utf8");
      return Promise.resolve();
    });
    return kept;
  };
  return { files, options, scratch, server, nextStart };
}

test("a file that was open when the process was killed is kept by the next one", async () => {
  const { files, scratch, nextStart } = stage({ takes: true });
  const file = await files.open("/a/letter.txt", 0, "made");
  await file.write(0, bytes("hello"), signal);
  // One that is only read, and one that was deleted, are nobody's loss.
  await files.open("/a/read.txt", 5, "there");
  const deleted = await files.open("/a/deleted.txt", 0, "made");
  await deleted.write(0, bytes("no"), signal);
  files.lost("/a/deleted.txt");
  await deleted.close(signal);
  files.moved("/a", "/b");
  await file.write(5, bytes(" there"), signal);
  expect(await nextStart()).toEqual({ "/b/letter.txt": "hello there" });
  expect(readdirSync(scratch)).toEqual([]);
});

test("a file that was sent is not kept", async () => {
  const { files, scratch, server, nextStart } = stage({ takes: true });
  const file = await files.open("/a", 0, "made");
  await file.write(0, bytes("one"), signal);
  await file.settle?.(true, signal);
  expect(server.get("/a")).toBe("one");
  // Killed now, the next start has nothing to say of it.
  expect(readdirSync(scratch).filter((name) => name.endsWith(".unsent"))).toEqual([]);
  await file.close(signal);
  expect(readdirSync(scratch)).toEqual([]);
  expect(await nextStart()).toEqual({});
});

test("a file that is not taken is on the disk here before its program hears of it", async () => {
  const disk = Promise.withResolvers<undefined>();
  let syncs = 0;
  const { files, options } = stage({
    takes: false,
    keeps: false,
    onLoad(file) {
      spyOn(file, "datasync").mockImplementation(() => {
        syncs++;
        return disk.promise;
      });
    },
  });
  const file = await files.open("/a", 3, "there");
  await file.write(0, bytes("hello"), signal);
  expect(syncs).toBe(0); // not at each write
  let heard = false;
  const settled = file.settle?.(true, signal).catch(() => {
    heard = true;
  });
  await Bun.sleep(20);
  expect([syncs, heard]).toEqual([1, false]);
  disk.resolve(undefined);
  await settled;
  expect(heard).toBe(true);
  options.takes = true;
  await file.close(signal);
});

test("a file that is taken does not wait for the disk here", async () => {
  const disk = Promise.withResolvers<undefined>();
  const { files, server } = stage({
    takes: true,
    onLoad: (file) => void spyOn(file, "datasync").mockImplementation(() => disk.promise),
  });
  const file = await files.open("/a", 3, "there");
  await file.write(0, bytes("hello"), signal);
  await file.settle?.(true, signal);
  expect(server.get("/a")).toBe("hello");
  disk.resolve(undefined);
  await file.close(signal);
});

test("what cannot be kept waits for the next start, and the one after it", async () => {
  const { files, nextStart } = stage({ takes: false, keeps: false });
  const file = await files.open("/a", 0, "made");
  await file.write(0, bytes("hello"), signal);
  const failure = (work: Promise<void> | undefined) => work?.catch((error: unknown) => error);
  expect(await failure(file.settle?.(true, signal))).toMatchObject({ code: "EHOSTUNREACH" });
  expect(await failure(file.close(signal))).toMatchObject({ code: "EHOSTUNREACH" });
  expect(await nextStart(false)).toEqual({});
  expect(await nextStart()).toEqual({ "/a": "hello" });
  expect(await nextStart()).toEqual({});
});

test("what cannot be kept at a start waits for the next, and what was kept does not", async () => {
  const scratch = temporary();
  for (const [name, path] of [
    ["1", "/a"],
    ["2", "/b"],
  ] as const) {
    writeFileSync(join(scratch, name), path);
    writeFileSync(join(scratch, `${name}.unsent`), path);
  }
  await keepLeft(scratch, leftIn(scratch), (path) =>
    path === "/a" ? Promise.resolve() : Promise.reject(new Error("full")),
  );
  expect(readdirSync(scratch).sort()).toEqual(["2", "2.unsent"]);
});

test("a file whose place was lost with the power is kept all the same", async () => {
  const scratch = temporary();
  for (const [name, text] of Object.entries({ 1: "text", 2: "" })) {
    writeFileSync(join(scratch, name), text);
    writeFileSync(join(scratch, `${name}.unsent`), "\0\0\0");
  }
  const kept: string[] = [];
  await keepLeft(scratch, leftIn(scratch), (path, name) => {
    kept.push(path, readFileSync(name, "utf8"));
    return Promise.resolve();
  });
  expect(kept).toEqual(["A file", "text"]);
  expect(readdirSync(scratch)).toEqual([]);
});

test("a kept file takes no other's name", async () => {
  const [from, folder] = [join(temporary(), "x"), temporary()];
  writeFileSync(from, "new");
  writeFileSync(join(folder, "a.txt"), "old");
  expect(await copyInto(folder, "a.txt", from)).toBe(join(folder, "a 2.txt"));
  expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("old");
  expect(readFileSync(join(folder, "a 2.txt"), "utf8")).toBe("new");
});
