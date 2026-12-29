import { expect, test } from "bun:test";
import { usageOf } from "./history-usage.ts";

const part = (hash: string, bytes: number) => ({ hash, bytes });

test("a part is counted once, and what a named version has is not the others'", () => {
  const usage = usageOf([
    { recordId: "a", named: false, parts: [part("x", 10), part("y", 5)] },
    { recordId: "a", named: true, parts: [part("x", 10)] },
    { recordId: "b", named: false, parts: [part("y", 5), part("z", 100)] },
  ]);
  expect(usage).toEqual({
    bytes: 105,
    namedBytes: 10,
    records: [
      { recordId: "b", versions: 1, named: 0, bytes: 105 },
      { recordId: "a", versions: 2, named: 1, bytes: 15 },
    ],
  });
});
