import { fixturePromise } from "../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { interpretLibrarySource } from "./library-interpret.ts";

test("library interpret settles after its errors, including when interpret fails", async () => {
  const order: string[] = [];
  const result = await interpretLibrarySource(
    () => {
      return fixturePromise(() => {
        order.push("error");
        return 2;
      });
    },
    "BusDispatch_.fire(1, null)",
    () => order.push("settled"),
  );
  expect(result).toBe(2);
  expect(order).toEqual(["error", "settled"]);

  const failed: string[] = [];
  {
    expect(
      interpretLibrarySource(
        () => {
          return fixturePromise(() => {
            failed.push("error");
            throw new Error("boom");
          });
        },
        "x",
        () => failed.push("settled"),
      ),
    ).rejects.toThrow("boom");
    await Promise.resolve();
  }
  expect(failed).toEqual(["error", "settled"]);
});
