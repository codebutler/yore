import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindWorkerHost } from "../../worker-host.ts";
import { nativeWorkerHost } from "../worker-host.ts";
import { createCopyRanges, type CopyRangeReply, type CopyRangeRequest } from "./copy-range.ts";

let releases: (() => unknown)[] = [];
afterEach(async () => {
  for (const release of releases.reverse()) await release();
  releases = [];
});

/** A thread that answers when it is told to. */
function thread() {
  const asked: CopyRangeRequest[] = [];
  const worker = {
    onmessage: null as ((event: { data: CopyRangeReply }) => void) | null,
    onerror: null as ((event: { message: string; preventDefault(): void }) => void) | null,
    postMessage: (request: CopyRangeRequest) => void asked.push(request),
    terminate() {},
  };
  let started = 0;
  releases.push(
    bindWorkerHost({
      createModuleWorker() {
        started++;
        return worker as unknown as Worker;
      },
    }),
  );
  const ranges = createCopyRanges();
  releases.push(() => ranges.dispose());
  return { asked, worker, ranges, started: () => started };
}

test("each copy hears of its own piece, from one thread that starts with the first", async () => {
  const { asked, worker, ranges, started } = thread();
  expect(started()).toBe(0);
  const first = ranges.host.copy(3, 4, 0, 10);
  const second = ranges.host.copy(5, 6, 20, 10);
  expect(asked).toEqual([
    { id: 1, from: 3, to: 4, at: 0, length: 10 },
    { id: 2, from: 5, to: 6, at: 20, length: 10 },
  ]);
  worker.onmessage?.({ data: { id: 2, result: "EXDEV" } });
  worker.onmessage?.({ data: { id: 1, result: 7 } });
  expect(await Promise.all([first, second])).toEqual([7, "EXDEV"]);
  expect(started()).toBe(1);
});

test("without its thread, copies are told to do without the system", async () => {
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const { worker, ranges, started } = thread();
    const waits = ranges.host.copy(3, 4, 0, 10);
    worker.onerror?.({ message: "no such library", preventDefault() {} });
    expect(await waits).toBe("ENOSYS");
    expect(await ranges.host.copy(3, 4, 0, 10)).toBe("ENOSYS");
    expect([started(), warned.mock.calls.length]).toEqual([1, 1]);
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
    expect(await ranges.host.copy(from.fd, from.fd, 0, 4)).not.toBeNumber();
  } finally {
    await from.close();
    await to.close();
  }
  expect(await readFile(join(root, "b"), "utf8")).toBe("one two three");
});
