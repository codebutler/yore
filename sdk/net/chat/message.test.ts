import { describe, expect, test } from "bun:test";
import { Color } from "../../std/color.ts";
import {
  DEFAULT_MESSAGE_COLOR,
  MAX_MESSAGE_TEXT_LENGTH,
  messageStyleOf,
  sanitizeMessageBody,
  sanitizeMessageStyle,
} from "./message.ts";

const plain = { bold: false, italic: false, underline: false, color: DEFAULT_MESSAGE_COLOR };

describe("messageStyleOf", () => {
  test("an unstyled line carries no style", () => {
    expect(messageStyleOf(plain)).toBeUndefined();
  });

  test("carries each toggle that is on", () => {
    expect(messageStyleOf({ ...plain, bold: true, underline: true })).toEqual({
      bold: true,
      underline: true,
    });
  });

  test("a colour rides as its Color text, a theme colour as its token", () => {
    expect(messageStyleOf({ ...plain, color: Color.hex("#336699") })).toEqual({
      color: "#336699",
    });
    expect(messageStyleOf({ ...plain, color: Color.accent })).toEqual({ color: "accent" });
    expect(messageStyleOf({ ...plain, color: Color.adaptive("#336699", "#88aadd") })).toEqual({
      color: "#336699/#88aadd",
    });
  });

  test("round-trips through the validator unchanged", () => {
    const style = messageStyleOf({
      bold: true,
      italic: true,
      underline: true,
      color: Color.hex("#aa0000"),
    });
    expect(sanitizeMessageStyle(style)).toEqual(style);
  });
});

describe("sanitizeMessageStyle", () => {
  test("missing or non-object styles are none", () => {
    for (const raw of [undefined, null, "bold", 7, true, [], ["bold"]]) {
      expect(sanitizeMessageStyle(raw)).toBeUndefined();
    }
  });

  test("an empty or all-false style is none", () => {
    expect(sanitizeMessageStyle({})).toBeUndefined();
    expect(sanitizeMessageStyle({ bold: false, italic: false })).toBeUndefined();
  });

  test("keeps real booleans and rejects truthy look-alikes", () => {
    expect(sanitizeMessageStyle({ bold: true, italic: "yes", underline: 1 })).toEqual({
      bold: true,
    });
  });

  test("drops unknown keys, including prototype keys", () => {
    const raw = JSON.parse(
      '{"bold":true,"font":"Comic Sans","size":400,"__proto__":{"italic":true},"css":"x"}',
    );
    const out = sanitizeMessageStyle(raw);
    expect(out).toEqual({ bold: true });
    expect(Object.keys(out ?? {})).toEqual(["bold"]);
  });

  test("ignores flags inherited rather than own", () => {
    const raw = Object.create({ bold: true, color: "#ff0000" });
    expect(sanitizeMessageStyle(raw)).toBeUndefined();
  });

  test("keeps a valid colour in its canonical Color text", () => {
    expect(sanitizeMessageStyle({ color: "#FFF" })).toEqual({ color: "#ffffff" });
    expect(sanitizeMessageStyle({ color: " accent " })).toEqual({ color: "accent" });
    expect(sanitizeMessageStyle({ color: "#fff/#000" })).toEqual({ color: "#ffffff/#000000" });
  });

  test("rejects colours that are not Color text", () => {
    for (const color of [
      "red",
      "rgb(255,0,0)",
      "#ff0000; background: url(https://evil.example/x)",
      "var(--c-accent)",
      "expression(alert(1))",
      "#12345",
      "#fff/#000/#111",
      "",
      42,
      { toString: () => "#ff0000" },
    ]) {
      expect(sanitizeMessageStyle({ color })).toBeUndefined();
    }
  });

  test("rejects an oversized colour before parsing it", () => {
    expect(sanitizeMessageStyle({ color: "#ffffff" + " ".repeat(10_000) })).toBeUndefined();
    expect(sanitizeMessageStyle({ bold: true, color: "a".repeat(100) })).toEqual({ bold: true });
  });
});

describe("sanitizeMessageBody", () => {
  test("a plain old-peer body passes unchanged", () => {
    expect(sanitizeMessageBody({ text: "hi" })).toEqual({ text: "hi" });
  });

  test("a styled body keeps its style", () => {
    expect(sanitizeMessageBody({ text: "hi", style: { bold: true, color: "#336699" } })).toEqual({
      text: "hi",
      style: { bold: true, color: "#336699" },
    });
  });

  test("a malformed style still shows the text, unstyled", () => {
    expect(sanitizeMessageBody({ text: "hi", style: "font-weight:900" })).toEqual({ text: "hi" });
    expect(
      sanitizeMessageBody({ text: "hi", style: { bold: "yes", color: "red; x: y", junk: 1 } }),
    ).toEqual({ text: "hi" });
  });

  test("keeps action only when it is true", () => {
    expect(sanitizeMessageBody({ text: "waves", action: true })).toEqual({
      text: "waves",
      action: true,
    });
    expect(sanitizeMessageBody({ text: "waves", action: "true" })).toEqual({ text: "waves" });
  });

  test("a body that is not an object, or text that is not a string, reads as empty", () => {
    for (const raw of [undefined, null, "hi", 3, ["hi"]]) {
      expect(sanitizeMessageBody(raw)).toEqual({ text: "" });
    }
    expect(sanitizeMessageBody({ text: { html: "<b>x</b>" } })).toEqual({ text: "" });
  });

  test("drops unknown body fields", () => {
    expect(sanitizeMessageBody({ text: "hi", html: "<b>hi</b>", onclick: "x" })).toEqual({
      text: "hi",
    });
  });

  test("cuts oversized text", () => {
    const out = sanitizeMessageBody({ text: "x".repeat(MAX_MESSAGE_TEXT_LENGTH + 50) });
    expect(out.text?.length).toBe(MAX_MESSAGE_TEXT_LENGTH);
  });
});
