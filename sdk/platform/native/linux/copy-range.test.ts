import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindWorkerHost } from "../../worker-host.ts";
import { nativeWorkerHost } from "../worker-host.ts";
import { createCopyRanges, type CopyRangeRequest } from "./copy-range.ts";

let releases: (() => unknown)[] = [];
afterEach(async () => {
  for (const release of releases.reverse()) await release();
  releases = [];
});

/** Threads that answer when they are told to. */
function threads() {
  const all = [] as {
    readonly asked: CopyRangeRequest[];
    onmessage: ((event: { data: number }) => void) | null;
    onerror: ((event: { message: string; preventDefault(): void }) => void) | null;
  }[];
  const release = bindWorkerHost({
    createModuleWorker() {
      const asked: CopyRangeRequest[] = [];
      const worker = {
        asked,
        onmessage: null,
        onerror: null,
        postMessage: (request: CopyRangeRequest) => void asked.push(request),
        terminate() {},
      };
      all.push(worker);
      return worker as unknown as Worker;
    },
  });
  const ranges = createCopyRanges();
  releases.push(release, () => ranges.dispose());
  return { all, ranges };
}

test("a copy keeps one thread, and does not wait for another one's piece", async () => {
  const { all, ranges } = threads();
  const slow = ranges.host.copy(3, 4, 0, 10);
  const quick = ranges.host.copy(5, 6, 20, 10);
  all[1]?.onmessage?.({ data: 7 });
  expect(await quick).toBe(7);
  void ranges.host.copy(5, 6, 27, 3);
  expect(all.map(({ asked }) => asked)).toEqual([
    [{ from: 3, to: 4, at: 0, length: 10 }],
    [
      { from: 5, to: 6, at: 20, length: 10 },
      { from: 5, to: 6, at: 27, length: 3 },
    ],
  ]);
  all[0]?.onmessage?.({ data: 10 });
  expect(await slow).toBe(10);
});

test("with four that wait for the system, the next copy does without it", async () => {
  const { all, ranges } = threads();
  const four = [3, 4, 5, 6].map((from) => ranges.host.copy(from, 9, 0, 10));
  expect(await ranges.host.copy(7, 9, 0, 10)).toBe(0);
  expect(all).toHaveLength(4);
  // The end does not wait for them either.
  await ranges.dispose();
  expect(await Promise.all(four)).toEqual([0, 0, 0, 0]);
});

test("without its thread, copies are told to do without the system", async () => {
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const { all, ranges } = threads();
    const waits = ranges.host.copy(3, 4, 0, 10);
    all[0]?.onerror?.({ message: "no such library", preventDefault() {} });
    expect(await waits).toBe(0);
    expect(await ranges.host.copy(3, 4, 0, 10)).toBe(0);
    expect([all.length, warned.mock.calls.length]).toEqual([1, 1]);
  } finally {
    warned.mockRestore();
  }
});

test.skipIf(process.platform !== "linux")("the kernel copies a piece to its place", async () => {
  const root = mkdtempSync(join(tmpdir(), "yore-copy-range-"));
  releases.push(() => {
    rmSync(root, { recursive: true });
  }, bindWorkerHost(nativeWorkerHost));
  const ranges = createCopyRanges();
  releases.push(() => ranges.dispose());
  writeFileSync(join(root, "a"), "one two three");
  const from = await open(join(root, "a"), "r");
  const to = await open(join(root, "b"), "wx");
  try {
    expect(await ranges.host.copy(from.fd, to.fd, 0, 4)).toBe(4);
    expect(await ranges.host.copy(from.fd, to.fd, 4, 100)).toBe(9);
    expect(await ranges.host.copy(from.fd, to.fd, 13, 100)).toBe(0);
    // Not one that is open to be read.
    expect(await ranges.host.copy(from.fd, from.fd, 0, 4)).toBe(0);
  } finally {
    await from.close();
    await to.close();
  }
  expect(await readFile(join(root, "b"), "utf8")).toBe("one two three");
});
