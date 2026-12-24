import { expect, test } from "bun:test";
import { lettingGo, type CopyMade } from "./copy-steps.ts";

/** What comes of a copy that has made `made`, and is stopped: `end` ends it. */
async function stopped(made: CopyMade, end?: (reject: (error: unknown) => void) => void) {
  const stop = new AbortController();
  const work = Promise.withResolvers<string>();
  const { onMade, run } = lettingGo(
    { signal: stop.signal, stoppingMs: 10 },
    "/home/films/a",
    "/mnt/Share/a",
  );
  const running = run(() => work.promise).then(String, (error: unknown) => {
    const { code } = error as { code?: unknown };
    return code === "ECANCELED" ? (error as Error).message : (error as Error).name;
  });
  onMade(made);
  stop.abort();
  end?.(work.reject);
  await Bun.sleep(30);
  work.resolve("done");
  return running;
}

const UNFINISHED = "The unfinished copy of “a” in “Share” is removed later.";

test("a copy that is stopped and does not end is let go of, and what there is of it said", async () => {
  expect(await stopped("nothing")).toBe("AbortError");
  expect(await stopped("part")).toBe(UNFINISHED);
  // It has taken effect: whoever asked for it hears how it ends.
  expect(await stopped("all")).toBe("done");
});

test("one that ends in time says what it could not take back", async () => {
  const reason = new DOMException("", "AbortError");
  const end = (reject: (error: unknown) => void) => {
    reject(reason);
  };
  expect(await stopped("nothing", end)).toBe("AbortError");
  expect(await stopped("part", end)).toBe(UNFINISHED);
});

test("the folder of one that is let go of is told of, and that it is gone after all", async () => {
  const left: [name: string, stays: boolean][] = [];
  const stop = new AbortController();
  const work = Promise.withResolvers<string>();
  const { onMade, onPart, run } = lettingGo(
    {
      signal: stop.signal,
      stoppingMs: 5,
      onLeft: (name, stays) => void left.push([name, stays]),
    },
    "/home/films/a",
    "/mnt/Share/a",
  );
  const running = run(() => work.promise).catch(() => "let go of");
  onPart("part-1", "there");
  onMade("part");
  stop.abort();
  expect(await running).toBe("let go of");
  expect(left.splice(0)).toEqual([["part-1", true]]);
  onMade("nothing");
  onPart("part-1", "gone");
  expect(left.splice(0)).toEqual([["part-1", false]]);
  work.resolve("done");
  // Of one that ends by itself only what stays is told.
  const other = lettingGo({ onLeft: (name, stays) => void left.push([name, stays]) }, "/a", "/b/a");
  other.onPart("part-2", "there");
  other.onPart("part-2", "gone");
  expect(left).toEqual([]);
  other.onPart("part-3", "stays");
  expect(left).toEqual([["part-3", true]]);
});
