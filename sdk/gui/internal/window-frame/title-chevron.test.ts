import { expect, test } from "bun:test";
import { WindowTitleChevron } from "./title-chevron.ts";

test("document title chevron is a semantic text-run", () => {
  expect(new WindowTitleChevron().snapshot()).toMatchObject({
    kind: "text-run",
    state: { content: { text: "▾" } },
  });
});
