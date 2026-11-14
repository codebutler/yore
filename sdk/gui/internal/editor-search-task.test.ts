import { expect, test } from "bun:test";
import { EditorSearchTask } from "./editor-search-task.ts";
import type { EditorSearchQuery } from "./editor-search.ts";

const query: EditorSearchQuery = {
  text: "(?<name>[a-z]+):(\\d+)",
  replacement: "$<name>=$2",
  caseSensitive: false,
  wholeWord: false,
  regexp: true,
};

test("search worker retains capture replacements and original UTF-16 offsets", async () => {
  const task = new EditorSearchTask();
  try {
    expect(await task.run("😀 x:12 y:3", query)).toEqual({
      matches: [
        { from: 3, to: 7, replacement: "x=12" },
        { from: 8, to: 11, replacement: "y=3" },
      ],
      error: null,
    });
    expect((await task.run("x", { ...query, text: "(" })).error).toBeString();
  } finally {
    await task.dispose();
  }
});

test("a stuck regex can be superseded without stale results", async () => {
  // Use the production budget for the valid replacement, including worker startup.
  const task = new EditorSearchTask();
  try {
    const stuck = task.run("a".repeat(100) + "!", { ...query, text: "(a+)+$" });
    const rejected = stuck.catch((error: unknown) => error);
    await Bun.sleep(30);
    const next = task.run("x:7", query);
    expect(await rejected).toMatchObject({ name: "AbortError" });
    expect((await next).matches).toEqual([{ from: 0, to: 3, replacement: "x=7" }]);
  } finally {
    await task.dispose();
  }
});

test("a stuck regex is bounded off-thread without partial matches", async () => {
  const task = new EditorSearchTask(100);
  try {
    expect(
      await task.run(("a".repeat(100) + "!\n").repeat(100), { ...query, text: "(a+)+$" }),
    ).toEqual({
      matches: [],
      error: "Search timed out",
    });
  } finally {
    await task.dispose();
  }
});

test("cancellation preserves the exact reason and disposal is awaited and idempotent", async () => {
  const task = new EditorSearchTask();
  const reason = { cancelled: true };
  const pending = task.run("a".repeat(100) + "!", { ...query, text: "(a+)+$" });
  const rejected = pending.catch((error: unknown) => error);
  task.cancel(reason);
  expect(await rejected).toBe(reason);
  const disposal = task.dispose();
  expect(task.dispose()).toBe(disposal);
  await disposal;
  expect(task.run("x", query)).rejects.toThrow("disposed");
  await Promise.resolve();
});
