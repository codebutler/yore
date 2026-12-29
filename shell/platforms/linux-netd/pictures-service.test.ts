import { expect, test } from "bun:test";
import { YoreError } from "../../../sdk/std/errors.ts";
import { picturesFrom } from "../linux-app/neighbor-pictures.ts";
import { pictureCalls, type PicturesOptions } from "./pictures-service.ts";

const PICTURE = Uint8Array.of(0xff, 0xd8, 1, 2);
const ask = (signal: AbortSignal) => ({ type: "image", px: 32, signal });

/** A program's side and `yore-netd`'s, with JSON between them as on the bus. */
function between(picture: PicturesOptions["picture"]) {
  const calls = pictureCalls({ root: "/run/neighbors", picture });
  return picturesFrom({
    async ask<Value>(member: string, ...args: readonly unknown[]) {
      const given = JSON.parse(JSON.stringify(args)) as never[];
      return (await calls[member]?.(...given)) as Value;
    },
  });
}

test("a program gets the picture a neighbor made, or hears that there is none", async () => {
  const asked: [string, number][] = [];
  const get = between((path, px) => {
    asked.push([path, px]);
    return Promise.resolve(path.endsWith("cat.jpg") ? new Blob([PICTURE]) : null);
  });
  const { signal } = new AbortController();
  const made = await get("/run/neighbors/Bob/Work/cat.jpg", ask(signal));
  expect(new Uint8Array((await made?.arrayBuffer()) ?? [])).toEqual(PICTURE);
  expect(made?.type).toBe("image/jpeg");
  expect(await get("/run/neighbors/Bob/Work/a.zip", ask(signal))).toBeNull();
  expect(asked).toEqual([
    ["/Bob/Work/cat.jpg", 32],
    ["/Bob/Work/a.zip", 32],
  ]);
  // Only of what is in their folders.
  expect(get("/home/user/cat.jpg", ask(signal))).rejects.toMatchObject({ code: "ENOENT" });
});

test("a neighbor that gives no answer is told from one that has no picture", async () => {
  const get = between((path) => Promise.reject(new YoreError(path, "EOFFLINE")));
  const { signal } = new AbortController();
  const answer = get("/run/neighbors/Bob/Work/cat.jpg", ask(signal));
  expect(answer).rejects.toMatchObject({ code: "EOFFLINE" });
  await answer.catch(() => {});
});

test("once nobody waits, the neighbor is not asked", async () => {
  let waits: AbortSignal | null = null;
  const get = between((_path, _px, signal) => {
    waits = signal;
    return new Promise((_, reject) => {
      signal.addEventListener("abort", () => {
        reject(new YoreError("left", "ECANCELLED"));
      });
    });
  });
  const leaves = new AbortController();
  const answer = get("/run/neighbors/Bob/Work/cat.jpg", ask(leaves.signal));
  await Bun.sleep(1);
  leaves.abort();
  const error = await answer.catch((reason: unknown) => reason);
  expect(error).toMatchObject({ code: "ECANCELLED" });
  await Bun.sleep(1);
  expect((waits as AbortSignal | null)?.aborted).toBe(true);
});
