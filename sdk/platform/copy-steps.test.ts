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

const UNFINISHED = "An unfinished copy of “a” is still in “Share”.";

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
