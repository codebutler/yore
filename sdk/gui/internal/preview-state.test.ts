import { expect, test } from "bun:test";
import { Button } from "./widgets/button.ts";
import { setPreviewState } from "./preview-state.ts";
import { widgetKernel } from "./widget-kernel-access.ts";

test("setPreviewState writes and clears the paint flag", () => {
  const button = new Button("Go");
  expect(widgetKernel(button).state.paint.previewState).toBeUndefined();
  setPreviewState(button, "pressed");
  expect(widgetKernel(button).state.paint.previewState).toBe("pressed");
  setPreviewState(button, null);
  expect("previewState" in widgetKernel(button).state.paint).toBe(false);
});
