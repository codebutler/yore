import { expect, test } from "bun:test";
import { madeVersionLabel } from "./made-version.ts";

test("the first make is v1; later ones count on from the highest", () => {
  expect(madeVersionLabel("Bill Splitter", [])).toBe("Made Bill Splitter v1");
  expect(
    madeVersionLabel("Bill Splitter", [
      "Made Bill Splitter v1",
      null,
      "Sent to Ada",
      "Made Bill Splitter v4",
    ]),
  ).toBe("Made Bill Splitter v5");
});

test("other apps' makes and look-alikes do not count", () => {
  expect(
    madeVersionLabel("Notes", ["Made Notes 2 v7", "Made Notes v2 (old)", "made Notes v9"]),
  ).toBe("Made Notes v1");
  expect(madeVersionLabel("C++ (beta)", ["Made C++ (beta) v2"])).toBe("Made C++ (beta) v3");
  expect(madeVersionLabel("  ", [])).toBe("Made App v1");
});
