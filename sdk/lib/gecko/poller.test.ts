import { describe, expect, test } from "bun:test";
import {
  classifyLocationChange,
  classifyLocationSample,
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

  test("a delayed pre-Back poll cannot overwrite the location callback", () => {
    const s = createPollState();
    classifyLocationChange(s, "http://a/next");
    const pending = s.revision;
    expect(classifyLocationChange(s, "http://a/previous")).toBe("navigate");
    expect(classifyLocationSample(s, "http://a/next", pending)).toBeNull();
    expect(s.href).toBe("http://a/previous");
    expect(classifyLocationSample(s, "http://a/previous", s.revision)).toBe("same");
  });

  test("returning to the same URL still invalidates older samples", () => {
    const s = createPollState();
    classifyLocationChange(s, "http://a/first");
    const pending = s.revision;
    classifyLocationChange(s, "http://a/second");
    classifyLocationChange(s, "http://a/first");
    expect(classifyLocationSample(s, "http://a/second", pending)).toBeNull();
    expect(s.href).toBe("http://a/first");
  });

  test("starting another load invalidates outstanding polls before its first callback", () => {
    const s = createPollState();
    classifyLocationChange(s, "http://a/old");
    const pending = s.revision;
    noteLoadStarted(s);
    expect(classifyLocationSample(s, "http://a/old", pending)).toBeNull();
    expect(s.href).toBeNull();
    expect(classifyLocationSample(s, "http://a/new", s.revision)).toBe("seed");
  });
});

test("foreign polling values keep native String receiver, defaults and failure identity", () => {
  const state = createPollState();
  const hints: string[] = [];
  const value = {
    [Symbol.toPrimitive](hint: string) {
      expect(this).toBe(value);
      hints.push(hint);
      return "foreign";
    },
  };
  expect(classifyLocationChange(state, value)).toBe("seed");
  expect(noteTitle(state, value)).toBe(true);
  expect(hints).toEqual(["string", "string"]);
  expect(classifyLocationChange(state, 0)).toBe("same");
  expect(noteTitle(state, 0)).toBe(true);
  expect(state.title).toBe("0");
  const symbol = Symbol("title");
  expect(noteTitle(state, symbol)).toBe(true);
  expect(state.title).toBe(String(symbol));
  const failure = new Error("original conversion failure");
  const throwing = {
    [Symbol.toPrimitive]() {
      throw failure;
    },
  };
  expect(() => noteTitle(state, throwing)).toThrow(failure);
});
