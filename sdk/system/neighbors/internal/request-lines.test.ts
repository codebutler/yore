import { expect, test } from "bun:test";
import { RequestLines } from "./request-lines.ts";

test("two at a time for each neighbor, in order, and an end to waiting", async () => {
  const lines = new RequestLines();
  const begun: string[] = [];
  const open = new Map<string, () => void>();
  const ask = (who: string, name: string) =>
    lines.take(who, () => {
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
  const fails = lines.take("b", () => Promise.reject(new Error("no")));
  expect(await fails.catch((error: unknown) => error)).toEqual(new Error("no"));
  for (const name of ["a1", "a3", "b1"]) open.get(name)?.();
  await settle();
  open.get("a4")?.();
  expect(await Promise.all([...first, other])).toEqual(["a1", "a2", "a3", "a4", "b1"]);
  const many = Array.from({ length: 515 }, (_, n) => ask("c", `c${String(n)}`));
  expect(await many.at(-1)).toBeNull();
});
