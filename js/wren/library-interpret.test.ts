import { expect, test } from "bun:test";
import { interpretLibrarySource } from "./library-interpret.ts";

test("library interpret settles after its errors, including when interpret fails", async () => {
  const order: string[] = [];
  const result = await interpretLibrarySource(
    async () => {
      order.push("error");
      return 2;
    },
    "BusDispatch_.fire(1, null)",
    () => order.push("settled"),
  );
  expect(result).toBe(2);
  expect(order).toEqual(["error", "settled"]);

  const failed: string[] = [];
  await expect(
    interpretLibrarySource(
      async () => {
        failed.push("error");
        throw new Error("boom");
      },
      "x",
      () => failed.push("settled"),
    ),
  ).rejects.toThrow("boom");
  expect(failed).toEqual(["error", "settled"]);
});
