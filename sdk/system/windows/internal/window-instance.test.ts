import { describe, expect, test } from "bun:test";
import { windowHandle } from "../../sdk/platform/window.ts";
import {
  createWindowInstanceKey,
  deleteWindowInstance,
  getWindowInstance,
  setWindowInstance,
} from "./window-instance.ts";

describe("window instance registry", () => {
  test("stores records by interned window handle", () => {
    const element = {};
    const handle = windowHandle(element);
    const record = { name: "editor", count: 1 };
    const key = createWindowInstanceKey<typeof record>("editor");

    setWindowInstance(handle, key, record);

    expect(getWindowInstance(windowHandle(element), key)).toBe(record);
    expect(getWindowInstance(windowHandle({}), key)).toBeUndefined();

    deleteWindowInstance(handle, key);
    expect(getWindowInstance(handle, key)).toBeUndefined();
  });

  test("isolates records stored under different keys", () => {
    const handle = windowHandle({});
    const textKey = createWindowInstanceKey<{ text: string }>("text");
    const paintKey = createWindowInstanceKey<{ pixels: number }>("paint");
    const text = { text: "hello" };
    const paint = { pixels: 4 };

    setWindowInstance(handle, textKey, text);
    setWindowInstance(handle, paintKey, paint);

    expect(getWindowInstance(handle, textKey)).toBe(text);
    expect(getWindowInstance(handle, paintKey)).toBe(paint);
    deleteWindowInstance(handle, textKey);
    expect(getWindowInstance(handle, textKey)).toBeUndefined();
    expect(getWindowInstance(handle, paintKey)).toBe(paint);
  });
});
