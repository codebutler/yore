import { expect, test } from "bun:test";
import { previewCaptureEnabled, registerWindowPreviews } from "./window-preview.ts";

test("preview capability owners restore only live registrations and stale disposal cannot disable a replacement", () => {
  const before = previewCaptureEnabled();
  const a = registerWindowPreviews(() => true);
  const b = registerWindowPreviews(() => false);
  expect(previewCaptureEnabled()).toBe(false);
  a();
  b();
  expect(previewCaptureEnabled()).toBe(before);
  const c = registerWindowPreviews(() => true);
  try {
    a();
    b();
    expect(previewCaptureEnabled()).toBe(true);
  } finally {
    c();
  }
  expect(previewCaptureEnabled()).toBe(before);
});
