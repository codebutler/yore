import { describe, expect, test } from "bun:test";
import { fetchChecked, listCounties, retryUrl, withRetries } from "./retry.ts";

/** The message a promise is rejected with (fails if it resolves). */
function rejectionOf(p: Promise<unknown>): Promise<string> {
  return p.then(
    () => {
      throw new Error("expected a rejection");
    },
    (e: unknown) => (e instanceof Error ? e.message : String(e)),
  );
}

const noSleep = (waits: number[]) => (ms: number) => {
  waits.push(ms);
  return Promise.resolve();
};

describe("withRetries", () => {
  test("retries with doubling, capped backoff then succeeds", async () => {
    const waits: number[] = [];
    let n = 0;
    const r = await withRetries(
      () => (++n < 5 ? Promise.reject(new Error("bad")) : Promise.resolve("ok")),
      { tries: 6, baseMs: 5000, maxMs: 30000, sleep: noSleep(waits) },
    );
    expect(r).toBe("ok");
    expect(waits).toEqual([5000, 10000, 20000, 30000]);
  });
  test("throws the last error after `tries`", async () => {
    let n = 0;
    expect(
      await rejectionOf(
        withRetries(() => Promise.reject(new Error(`e${String(++n)}`)), {
          tries: 3,
          sleep: noSleep([]),
        }),
      ),
    ).toMatch("e3");
    expect(n).toBe(3);
  });
});

describe("listCounties", () => {
  test("retries an empty 200 body until counties appear", async () => {
    const bodies = [
      "",
      "<html>blocked</html>",
      '<a href="09003.zip">x</a><a href="09001.zip">y</a><a href="10001.zip">z</a>',
    ];
    let i = 0;
    const waits: number[] = [];
    const r = await listCounties(() => Promise.resolve(bodies[i++] ?? ""), "09", "1992 09", {
      sleep: noSleep(waits),
    });
    expect(r).toEqual(["09001", "09003"]);
    expect(waits.length).toBe(2);
  });
  test("fails after all tries with the body in the message", async () => {
    expect(
      await rejectionOf(
        listCounties(() => Promise.resolve("garbage"), "09", "1992 09", {
          tries: 2,
          sleep: noSleep([]),
        }),
      ),
    ).toMatch(/no counties \(7 bytes: "garbage"\)/);
  });
});

describe("retryUrl", () => {
  test("the first try asks for the plain URL; later tries bypass an edge-cached answer", () => {
    const u = "https://www2.census.gov/geo/tiger/tiger2006se/NY/TGR36029.ZIP";
    expect(retryUrl(u, 1)).toBe(u);
    expect(retryUrl(u, 2)).toBe(`${u}?retry=2`);
    expect(retryUrl(`${u}?a=1`, 3)).toBe(`${u}?a=1&retry=3`);
  });
});

describe("fetchChecked", () => {
  test("drops a copy that fails the check, whatever the failure, and fetches again", async () => {
    const fetched: number[] = [];
    const dropped: string[] = [];
    const got = await fetchChecked(
      (attempt) => {
        fetched.push(attempt);
        return Promise.resolve(attempt === 1 ? "html" : attempt === 2 ? "empty" : "zip");
      },
      (body) => {
        if (body === "html")
          return Promise.reject(new Error("unzip: End-of-central-directory signature not found"));
        if (body === "empty") return Promise.reject(new Error("no RT1"));
        return Promise.resolve();
      },
      (body) => dropped.push(body),
      { tries: 4, sleep: noSleep([]) },
    );
    expect(got).toBe("zip");
    expect(fetched).toEqual([1, 2, 3]);
    expect(dropped).toEqual(["html", "empty"]);
  });
  test("throws the last failure once the tries run out, with every copy dropped", async () => {
    const dropped: number[] = [];
    expect(
      await rejectionOf(
        fetchChecked(
          (attempt) => Promise.resolve(attempt),
          (n) => Promise.reject(new Error(`bad ${String(n)}`)),
          (n) => dropped.push(n),
          { tries: 2, sleep: noSleep([]) },
        ),
      ),
    ).toMatch("bad 2");
    expect(dropped).toEqual([1, 2]);
  });
});
