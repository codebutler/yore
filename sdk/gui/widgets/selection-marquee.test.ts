import { expect, test } from "bun:test";
import { RSelectionMarquee } from "./selection-marquee.ts";

test("selection marquee retains its frame and semantic selection face", () => {
  expect(new RSelectionMarquee().frame(10, 20, 80, 40).snapshot()).toMatchObject({
    kind: "selection-marquee",
    state: {
      layout: {
        position: "absolute",
        left: { unit: "px", value: 10 },
        top: { unit: "px", value: 20 },
        width: { unit: "px", value: 80 },
        height: { unit: "px", value: 40 },
        zIndex: 1,
      },
      paint: {
        border: { color: { token: "accent", opacity: 0.7 }, width: 1, pattern: "dashed" },
        background: { token: "accent", opacity: 0.12 },
        pointerEvents: "none",
      },
    },
  });
});
