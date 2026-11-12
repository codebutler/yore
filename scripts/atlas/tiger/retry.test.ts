import { describe, expect, test } from "bun:test";
import { listCounties, withRetries } from "./retry.ts";

const noSleep = (waits: number[]) => async (ms: number) => void waits.push(ms);

describe("withRetries", () => {
  test("retries with doubling, capped backoff then succeeds", async () => {
    const waits: number[] = [];
    let n = 0;
    const r = await withRetries(
      async () => {
        if (++n < 5) throw new Error("bad");
        return "ok";
      },
      { tries: 6, baseMs: 5000, maxMs: 30000, sleep: noSleep(waits) },
    );
    expect(r).toBe("ok");
    expect(waits).toEqual([5000, 10000, 20000, 30000]);
  });
  test("throws the last error after `tries`", async () => {
    let n = 0;
    await expect(
      withRetries(
        async () => {
          throw new Error(`e${++n}`);
        },
        { tries: 3, sleep: noSleep([]) },
      ),
    ).rejects.toThrow("e3");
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
    const r = await listCounties(async () => bodies[i++], "09", "1992 09", {
      sleep: noSleep(waits),
    });
    expect(r).toEqual(["09001", "09003"]);
    expect(waits.length).toBe(2);
  });
  test("fails after all tries with the body in the message", async () => {
    await expect(
      listCounties(async () => "garbage", "09", "1992 09", { tries: 2, sleep: noSleep([]) }),
    ).rejects.toThrow(/no counties \(7 bytes: "garbage"\)/);
  });
});
