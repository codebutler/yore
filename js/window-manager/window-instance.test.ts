import { describe, expect, test } from "bun:test";
import { Window } from "../../sdk/gui/toolkit.ts";
import {
  createWindowInstanceKey,
  deleteWindowInstance,
  getWindowInstance,
  setWindowInstance,
} from "./window-instance.ts";

describe("window instance registry", () => {
  test("stores records by semantic window identity", () => {
    const window = new Window({ frame: { name: "editor" } });
    const other = new Window({ frame: { name: "other" } });
    const record = { name: "editor", count: 1 };
    const key = createWindowInstanceKey<typeof record>("editor");

    setWindowInstance(window, key, record);

    expect(getWindowInstance(window, key)).toBe(record);
    expect(getWindowInstance(other, key)).toBeUndefined();

    deleteWindowInstance(window, key);
    expect(getWindowInstance(window, key)).toBeUndefined();
  });

  test("isolates records stored under different keys", () => {
    const window = new Window({ frame: { name: "editor" } });
    const textKey = createWindowInstanceKey<{ text: string }>("text");
    const paintKey = createWindowInstanceKey<{ pixels: number }>("paint");
    const text = { text: "hello" };
    const paint = { pixels: 4 };

    setWindowInstance(window, textKey, text);
    setWindowInstance(window, paintKey, paint);

    expect(getWindowInstance(window, textKey)).toBe(text);
    expect(getWindowInstance(window, paintKey)).toBe(paint);
    deleteWindowInstance(window, textKey);
    expect(getWindowInstance(window, textKey)).toBeUndefined();
    expect(getWindowInstance(window, paintKey)).toBe(paint);
  });
});
