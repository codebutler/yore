import { expect, test } from "bun:test";
import { PreviewStamp } from "./preview-stamp.ts";

test("PreviewStamp retains watermark content and placement", () => {
  expect(new PreviewStamp("PR Preview #950").snapshot()).toMatchObject({
    kind: "preview-stamp",
    state: {
      layout: {
        position: "fixed",
        left: { unit: "px", value: 14 },
        bottom: { unit: "px", value: 46 },
      },
      content: { text: "PR Preview #950" },
    },
  });
});
