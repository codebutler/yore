import { describe, expect, test } from "bun:test";
import {
  classifyLocationChange,
  createPollState,
  noteLoadSettled,
  noteLoadStarted,
  noteTitle,
} from "./poller.ts";

describe("poller heuristics", () => {
  test("first sample after load seeds without navigating", () => {
    const s = createPollState();
    noteLoadStarted(s);
    expect(classifyLocationChange(s, "http://a/x")).toBe("seed");
    expect(s.href).toBe("http://a/x");
  });

  test("same-load change (before settle) is a redirect", () => {
    const s = createPollState();
    noteLoadStarted(s);
    classifyLocationChange(s, "http://a/x");
    expect(classifyLocationChange(s, "http://a/y")).toBe("redirect");
  });

  test("post-settle change is a navigate", () => {
    const s = createPollState();
    noteLoadStarted(s);
    classifyLocationChange(s, "http://a/x");
    noteLoadSettled(s);
    expect(classifyLocationChange(s, "http://a/z")).toBe("navigate");
  });

  test("unchanged href is same", () => {
    const s = createPollState();
    noteLoadStarted(s);
    classifyLocationChange(s, "http://a/x");
    expect(classifyLocationChange(s, "http://a/x")).toBe("same");
  });

  test("noteTitle detects changes", () => {
    const s = createPollState();
    expect(noteTitle(s, "A")).toBe(true);
    expect(noteTitle(s, "A")).toBe(false);
    expect(noteTitle(s, "B")).toBe(true);
  });
});
