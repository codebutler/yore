import { expect, test } from "bun:test";
import { RequestLines } from "./request-lines.ts";

test("two at a time for each neighbor, in order, and an end to waiting", async () => {
  const lines = new RequestLines();
  const begun: string[] = [];
  const open = new Map<string, () => void>();
  const ask = (who: string, name: string) =>
    lines.take(who, `${who}-1`, () => {
      begun.push(name);
      return new Promise<string>((resolve) =>
        open.set(name, () => {
          resolve(name);
        }),
      );
    });
  const settle = async () => {
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
  };
  const first = ["a1", "a2", "a3", "a4"].map((name) => ask("a", name));
  const other = ask("b", "b1");
  await settle();
  expect(begun).toEqual(["a1", "a2", "b1"]);
  open.get("a2")?.();
  await settle();
  expect(begun).toEqual(["a1", "a2", "b1", "a3"]);
  // One that fails makes room too.
  const fails = lines.take("b", "b-1", () => Promise.reject(new Error("no")));
  expect(await fails.catch((error: unknown) => error)).toEqual(new Error("no"));
  for (const name of ["a1", "a3", "b1"]) open.get(name)?.();
  await settle();
  open.get("a4")?.();
  expect(await Promise.all([...first, other])).toEqual(["a1", "a2", "a3", "a4", "b1"]);
  const many = Array.from({ length: 515 }, (_, n) => ask("c", `c${String(n)}`));
  expect(await many.at(-1)).toBe("busy");
});

test("what waits goes with the neighbor that left, or with everybody", async () => {
  const lines = new RequestLines();
  const begun: string[] = [];
  const open: (() => void)[] = [];
  const ask = (peer: string, name: string) =>
    lines.take("a", peer, () => {
      begun.push(name);
      return new Promise<string>((resolve) =>
        open.push(() => {
          resolve(name);
        }),
      );
    });
  // The same neighbor by two connections, one of which ends.
  const first = ["old", "new", "old", "new", "new"].map((peer, n) => ask(peer, String(n)));
  await Promise.resolve();
  lines.forget("old");
  expect(await first[2]).toBe("left");
  open[0]?.();
  expect(await first[0]).toBe("left"); // begun, and nobody to tell
  expect(begun).toEqual(["0", "1", "3"]);
  lines.clear();
  expect(await first[4]).toBe("ended");
  for (const one of open) one();
  expect(await Promise.all([first[1], first[3]])).toEqual(["ended", "ended"]);
  expect(begun).toHaveLength(3);
  // Whoever asks from now on is answered.
  const later = ask("new", "5");
  open.at(-1)?.();
  expect(await later).toBe("5");
});

test("one dropped in the moment its turn comes leaves its place to the next", async () => {
  const lines = new RequestLines();
  const open: (() => void)[] = [];
  const held = () =>
    new Promise<string>((resolve) =>
      open.push(() => {
        resolve("held");
      }),
    );
  void lines.take("a", "old", held);
  void lines.take("a", "old", held);
  const third = lines.take("a", "old", held);
  const fourth = lines.take("a", "old", held);
  await Promise.resolve();
  // Every moment between the end of the first two and the turn of the others.
  for (const one of open) one();
  for (let turn = 0; turn < 3; turn++) {
    await Promise.resolve();
    lines.forget("old");
  }
  expect(await third).toBe("left");
  expect(await fourth).toBe("left");
  expect(await lines.take("a", "new", () => Promise.resolve("served"))).toBe("served");
  expect(await lines.take("a", "new", () => Promise.resolve("served"))).toBe("served");
});
