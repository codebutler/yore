import { describe, expect, test } from "bun:test";
import { releaseWobbleSkip } from "./window-effects-wobbly.ts";

function host(display = "block") {
  return {
    _cbSkipPaint: true,
    _cbSkipInteractive: true,
    style: { display, visibility: "hidden", pointerEvents: "none" },
  };
}

describe("releaseWobbleSkip", () => {
  test("a member still on its host is handed back through skip(false)", () => {
    const pane = host();
    const calls: boolean[] = [];
    releaseWobbleSkip(pane, pane, (skipped) => {
      calls.push(skipped);
      if (!skipped) {
        pane._cbSkipPaint = false;
        pane._cbSkipInteractive = false;
      }
    });
    expect(calls).toEqual([false]);
    expect(pane._cbSkipPaint).toBe(false);
    expect(pane._cbSkipInteractive).toBe(false);
  });

  test("a detached or re-hosted pane clears the canvas this run skipped", () => {
    const captured = host();
    const replacement = host();
    const calls: boolean[] = [];
    releaseWobbleSkip(captured, null, (skipped) => calls.push(skipped));
    expect(calls).toEqual([]);
    expect(captured._cbSkipPaint).toBe(false);
    expect(captured._cbSkipInteractive).toBe(false);
    expect(captured.style.visibility).toBe("");
    expect(captured.style.pointerEvents).toBe("auto");

    const swapped = host();
    releaseWobbleSkip(swapped, replacement, (skipped) => calls.push(skipped));
    expect(calls).toEqual([]);
    expect(swapped._cbSkipPaint).toBe(false);
    expect(replacement._cbSkipPaint).toBe(true);
  });

  test("a display:none host keeps its visibility while the skip flag drops", () => {
    const pane = host("none");
    releaseWobbleSkip(pane, null, () => {
      throw new Error("skip() would miss the captured host");
    });
    expect(pane._cbSkipPaint).toBe(false);
    expect(pane.style.visibility).toBe("hidden");
    expect(pane.style.pointerEvents).toBe("none");
  });
});
