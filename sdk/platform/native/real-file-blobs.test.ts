import { afterAll, expect, test } from "bun:test";
import {
  mkdtempSync,
  readlinkSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBlobSpanReader } from "../blob-span-reader.ts";
import { driveLeaving } from "../drives.ts";
import { createFileBlobs } from "./real-file-blobs.ts";

const root = mkdtempSync(join(tmpdir(), "file-blobs-"));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});
const linuxTest = test.skipIf(process.platform !== "linux");

/** Whether this process has `path`, or what was there, open. */
const isOpen = (path: string) =>
  readdirSync("/proc/self/fd").some((fd) => {
    try {
      return readlinkSync(`/proc/self/fd/${fd}`).startsWith(path);
    } catch {
      return false;
    }
  });
async function until(done: () => boolean, ms = 5000) {
  for (const end = Date.now() + ms; !done() && Date.now() < end; ) await Bun.sleep(20);
  return done();
}

linuxTest("a file is read later, and is the same file once another has its name", async () => {
  const files = createFileBlobs();
  const path = join(root, "disc.iso");
  writeFileSync(path, "the first disc");
  const blob = await files.open(path, "application/x-iso9660-image");
  expect(blob.type).toBe("application/x-iso9660-image");
  writeFileSync(`${path}.new`, "another disc altogether");
  renameSync(`${path}.new`, path);
  expect(blob.size).toBe(14);
  expect(await blob.slice(4, 9).text()).toBe("first");
  const again = await files.open(path, "");
  expect(await again.text()).toBe("another disc altogether");
  expect(files.held()).toBe(2);
  const refused = await files.open("/dev/zero", "").catch((error: unknown) => error);
  expect(refused).toMatchObject({ code: "ENOTSUP" });
  expect(await blob.text()).toBe("the first disc");
});

linuxTest("a file goes some time after the last that read it, and not before", async () => {
  const files = createFileBlobs({ idleMs: 100 });
  const path = join(root, "machine.img");
  writeFileSync(path, "a disk of a machine");
  // A part keeps it: of the whole there is nothing left.
  const kept: Blob[] = [];
  // In a function of its own: one that waits keeps what it had in hand.
  const keep = async () => {
    kept.push((await files.open(path, "")).slice(2, 6));
  };
  const read = async () => kept[0]?.text();
  await keep();
  rmSync(path);
  await Bun.sleep(600);
  expect(files.held()).toBe(1);
  expect(await read()).toBe("disk");
  kept.length = 0;
  expect(await until(() => files.held() === 0)).toBe(true);
  expect(isOpen(path)).toBe(false);
});

linuxTest("a file on a drive that is ejected goes at once, when nobody wants it", async () => {
  const files = createFileBlobs();
  const path = join(root, "film.mkv");
  writeFileSync(path, "a long film");
  const kept: Blob[] = [];
  const keep = async () => {
    kept.push(await files.open(path, ""));
  };
  await keep();
  await driveLeaving(root);
  expect(files.held()).toBe(1);
  expect(await kept[0]?.text()).toBe("a long film");
  kept.length = 0;
  // What had it in hand a moment ago may keep it for one more look.
  for (let tries = 0; files.held() && tries < 5; tries++) await driveLeaving(root);
  expect(files.held()).toBe(0);
});

linuxTest("a copy in a worker finds nothing once the file went, and never another", async () => {
  const files = createFileBlobs({ idleMs: 100 });
  const path = join(root, "big.bin");
  writeFileSync(path, "what the worker reads");
  const copied = async () => structuredClone(await files.open(path, ""));
  const copy = await copied();
  const read = await createBlobSpanReader(structuredClone(copy));
  rmSync(path);
  expect(await copy.slice(0, 4).text()).toBe("what");
  expect(await until(() => files.held() === 0)).toBe(true);
  // What opened the file itself reads on, as a machine's disk does.
  expect(new TextDecoder().decode(read(9, 6))).toBe("worker");
  expect(
    await copy
      .slice(0, 4)
      .text()
      .catch((error: unknown) => error),
  ).toMatchObject({
    code: "ENOENT",
  });
});

linuxTest("a file that is written over where it is stays what it was to its Blobs", async () => {
  const files = createFileBlobs({ idleMs: 100 });
  const path = join(root, "linked.img");
  const old = "what it held";
  const writeOver = async (copy: string | null) => {
    await files.keepOld(statSync(path), new TextEncoder().encode(old), copy);
    if (copy !== null) rmSync(copy, { force: true });
    writeFileSync(path, "what it holds now");
  };
  // In a function of its own: one that waits keeps what it had in hand.
  const readOver = async (copy: string | null) => {
    writeFileSync(path, old);
    if (copy !== null) writeFileSync(copy, old);
    const blob = await files.open(path, "");
    const part = blob.slice(5, 7);
    await writeOver(copy);
    expect(await blob.text()).toBe(old);
    expect(await part.text()).toBe("it");
    expect(await (await files.open(path, "")).text()).toBe("what it holds now");
  };
  await readOver(`${path}.copy`);
  await readOver(null);
  // The copies take no space once nobody has a Blob of them, nor are any made then.
  expect(await until(() => files.held() === 0)).toBe(true);
  await writeOver(join(root, "not there"));
  expect(files.held()).toBe(0);
});

linuxTest(
  "written over under two names at once, it keeps the copy that was made first",
  async () => {
    const files = createFileBlobs({ idleMs: 100 });
    const path = join(root, "twice.img");
    writeFileSync(path, "what it held");
    const [first, second] = [`${path}.1`, `${path}.2`];
    writeFileSync(first, "what it held");
    // Read when the other write had begun.
    writeFileSync(second, "what it is t");
    const blob = await files.open(path, "");
    const was = statSync(path);
    await Promise.all([
      files.keepOld(was, new Uint8Array(), first),
      files.keepOld(was, new Uint8Array(), second),
    ]);
    writeFileSync(path, "what it holds now");
    expect(await blob.text()).toBe("what it held");
    expect(files.held()).toBe(1);
  },
);
