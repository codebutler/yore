import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { holdsDocument, saveQueue } from "../saves.ts";

test("unchanged admitted markup does not rewrite source; changed snapshots save in order", async () => {
  const writes: string[] = [];
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const owner = saveQueue(async (html) => {
    writes.push(html);
    if (html === "first") await wait;
  });
  owner.loaded(null, "<p>normalized</p>");
  await owner.save("<p>normalized</p>");
  expect(writes).toEqual([]);
  const first = owner.save("first");
  const second = owner.save("second");
  await Promise.resolve();
  await Promise.resolve();
  expect(writes).toEqual(["first"]);
  let settled = false;
  void second.then(() => {
    settled = true;
  });
  expect(settled).toBe(false);
  release();
  await first;
  await second;
  expect(writes).toEqual(["first", "second"]);
  await owner.save("second");
  expect(writes).toEqual(["first", "second"]);
});

test("failed saves retain original failure identity and can be retried", async () => {
  const failure = { code: "EROFS", cause: "test write failure" };
  let calls = 0;
  const owner = saveQueue(() => {
    return fixturePromise(() => {
      // oxlint-disable-next-line typescript/only-throw-error -- Verify original non-Error write failure identity survives retry.
      if (++calls === 1) throw failure;
    });
  });
  const first = owner.save("changed");
  expect(owner.settled()).toBe(first);
  expect(await first.catch((error: unknown) => error)).toBe(failure);
  expect(await owner.settled().catch((error: unknown) => error)).toBe(failure);
  await owner.save("changed");
  expect(calls).toBe(2);
  await owner.save("changed");
  expect(calls).toBe(2);
});

test("asynchronous editor checkpoints write in request order, not completion order", async () => {
  const writes: string[] = [];
  const owner = saveQueue((html) => {
    return fixturePromise(() => {
      writes.push(html);
    });
  });
  let resolveFirst!: (html: string) => void;
  const firstCheckpoint = new Promise<string>((resolve) => {
    resolveFirst = resolve;
  });
  const first = owner.save(firstCheckpoint);
  const second = owner.save(Promise.resolve("newer"));
  await Promise.resolve();
  await Promise.resolve();
  expect(writes).toEqual([]);
  resolveFirst("older");
  await Promise.all([first, second]);
  expect(writes).toEqual(["older", "newer"]);
  expect(owner.settled()).toBe(second);
});

test("checkpoint failure cannot write or mark bytes saved, and retains exact failure", async () => {
  const writes: string[] = [];
  const failure = { kind: "editor checkpoint failed" };
  const owner = saveQueue((html) => {
    return fixturePromise(() => {
      writes.push(html);
    });
  });
  owner.loaded(null, "original");
  // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Verify a raw checkpoint rejection is neither wrapped nor replaced.
  const failed = owner.save(Promise.reject(failure));
  expect(await failed.catch((error: unknown) => error)).toBe(failure);
  expect(await owner.settled().catch((error: unknown) => error)).toBe(failure);
  expect(writes).toEqual([]);
  await owner.save(Promise.resolve("original"));
  expect(writes).toEqual([]);
  await owner.save(Promise.resolve("changed"));
  expect(writes).toEqual(["changed"]);
});

test("a file that could not be read is never written over", async () => {
  const written: string[] = [];
  const told: string[] = [];
  const saves = saveQueue(
    (content) => {
      written.push(content);
      return Promise.resolve({ modifiedAt: 2, size: content.length });
    },
    {
      saved: () => told.push("saved"),
      failed: () => told.push("failed"),
      unreadable: () => told.push("unreadable"),
    },
  );
  saves.unreadable("", new Error("not a spreadsheet"));
  saves.unreadable("");
  // The empty document shown instead is nothing to save.
  await saves.save("");
  await saves.save("{}").then(
    () => told.push("wrote"),
    () => {},
  );
  expect(written).toEqual([]);
  expect(told).toEqual(["unreadable", "saved", "failed"]);
  // An older version of it was put back.
  saves.loaded({ modifiedAt: 3, size: 2 }, "{}");
  await saves.save("{1}");
  expect(written).toEqual(["{1}"]);
});

test("what a document app keeps is a JSON object, or nothing yet", () => {
  for (const body of [undefined, null, "", "  ", "{}", '{"cells":{}}'])
    expect(holdsDocument({ body })).toBe(true);
  for (const body of ["{", "[1]", "3", "null", "a,b,c", 7])
    expect(holdsDocument({ body })).toBe(false);
  // Content that did not come as text is a document not read, not a new one.
  expect(holdsDocument({ size: 0 })).toBe(true);
  expect(holdsDocument({ size: 5_000_000 })).toBe(false);
});
