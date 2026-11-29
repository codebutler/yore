import { describe, expect, test } from "bun:test";
import { Color } from "../../std/color.ts";
import {
  DEFAULT_MESSAGE_COLOR,
  messageColorOf,
  messageStyleOf,
  outgoingMessageStyle,
  sanitizeMessageBody,
  sanitizeMessageStyle,
  type MessageStyle,
} from "./message.ts";

const plain = { bold: false, italic: false, underline: false, color: DEFAULT_MESSAGE_COLOR };

/** A sender's resolver, as `resolveColorHex` answers it in a light theme whose
 *  accent is #28468c. Anything else would be a fixed colour, never asked. */
const lightHex = (color: Color): string =>
  color.token === "accent" ? "#28468C" : (color.hexIn("light") ?? "#000000");

/** The composer's style for a colour, resolved by `lightHex`. */
const styleFor = (color: Color) => messageStyleOf({ ...plain, color }, lightHex);

describe("messageStyleOf", () => {
  test("an unstyled line carries no style", () => {
    expect(messageStyleOf(plain, lightHex)).toBeUndefined();
  });

  test("carries each toggle that is on", () => {
    expect(messageStyleOf({ ...plain, bold: true, underline: true }, lightHex)).toEqual({
      bold: true,
      underline: true,
    });
  });

  test("a fixed colour rides as its hex alone, exactly as before", () => {
    expect(styleFor(Color.hex("#336699"))).toEqual({ color: "#336699" });
    expect(styleFor(Color.hex("#ABC"))).toEqual({ color: "#aabbcc" });
  });

  test("a theme colour or a pair rides as the hex it paints now, plus its Color text", () => {
    expect(styleFor(Color.accent)).toEqual({ color: "#28468c", themeColor: "accent" });
    expect(styleFor(Color.adaptive("#336699", "#88aadd"))).toEqual({
      color: "#336699",
      themeColor: "#336699/#88aadd",
    });
  });

  test("a resolver that answers no hex leaves only the Color text", () => {
    expect(messageStyleOf({ ...plain, color: Color.accent }, () => "accent")).toEqual({
      themeColor: "accent",
    });
  });

  test("round-trips through the validator unchanged", () => {
    for (const color of [
      Color.hex("#aa0000"),
      Color.accent,
      Color.adaptive("#010203", "#fefdfc"),
    ]) {
      const style = messageStyleOf({ bold: true, italic: true, underline: true, color }, lightHex);
      expect(sanitizeMessageStyle(style)).toEqual(style);
      expect(outgoingMessageStyle(style)).toEqual(style);
    }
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
    const raw: unknown = JSON.parse(
      '{"bold":true,"font":"Comic Sans","size":400,"__proto__":{"italic":true},"css":"x"}',
    );
    const out = sanitizeMessageStyle(raw);
    expect(out).toEqual({ bold: true });
    expect(Object.keys(out ?? {})).toEqual(["bold"]);
  });

  test("ignores flags inherited rather than own", () => {
    const raw: unknown = Object.create({ bold: true, color: "#ff0000" });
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
});

describe("messageColorOf", () => {
  test("prefers themeColor, falls back to color", () => {
    expect(messageColorOf({ color: "#28468c", themeColor: "accent" })?.toString()).toBe("accent");
    expect(messageColorOf({ color: "#336699" })?.toString()).toBe("#336699");
    // A build between the Color value and the two keys sent the token in `color`.
    expect(messageColorOf({ color: "accent" })?.toString()).toBe("accent");
  });

  test("a themeColor this build cannot read falls back to the sender's hex", () => {
    for (const themeColor of ["sparkle", "#12345", "accent; x", 7, null, {}, "a".repeat(100)]) {
      expect(messageColorOf({ color: "#28468c", themeColor })?.toString()).toBe("#28468c");
    }
  });

  test("no readable colour is the default, never a throw", () => {
    const garbage: unknown[] = [
      undefined,
      null,
      "accent",
      42,
      [],
      {},
      { color: null },
      { color: 0xff0000 },
      { color: { toString: () => "#ff0000" } },
      { color: ["#ff0000"] },
      { color: "sparkle" },
      { color: "rgb(1,2,3)" },
      { color: "#ff0000; background: url(x)" },
      { themeColor: "sparkle" },
      { color: "sparkle", themeColor: "glitter" },
      { themeColor: 3, color: false },
    ];
    for (const raw of garbage) {
      expect(() => messageColorOf(raw)).not.toThrow();
      expect(messageColorOf(raw)).toBeNull();
    }
  });
});

describe("outgoingMessageStyle", () => {
  test("never puts a token or a pair in `color`", () => {
    expect(outgoingMessageStyle({ color: "accent" })).toEqual({ themeColor: "accent" });
    expect(outgoingMessageStyle({ bold: true, color: "#fff/#000" })).toEqual({
      bold: true,
      themeColor: "#ffffff/#000000",
    });
    // A themeColor already present wins; the unreadable-to-old `color` still goes.
    expect(outgoingMessageStyle({ color: "danger", themeColor: "accent" })).toEqual({
      themeColor: "accent",
    });
  });

  test("keeps a plain hex, in canonical form", () => {
    expect(outgoingMessageStyle({ color: "#ABC" })).toEqual({ color: "#aabbcc" });
    expect(outgoingMessageStyle({ color: "#28468c", themeColor: "accent" })).toEqual({
      color: "#28468c",
      themeColor: "accent",
    });
  });
});

// ── Mixed Buzz versions ────────────────────────────────────────────────────
//
// Builds from before the Color value (e728bd771, #1154) painted a received
// style with the toolkit's `hexColor`, which throws on anything but a hex:
//
//   // e728bd771^ apps/buzz/im-window-view.ts `bodySpan` (and the room line in
//   // chat-room-view.ts): `if (st.color) span.foreground(hex(st.color));`
//   // e728bd771^ sdk/gui/internal/widgets/widget.ts:159
//   export const hexColor = (value: string, opacity = 1): RgbColor => {
//     const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
//     if (!match) throw new Error(`invalid retained hex color: ${value}`);
//     …
//
// `oldPaint` is that path, verbatim in behaviour: it returns the rgb the old
// build painted, or throws where it threw. The old build had no sanitizer: the
// received body went to the renderer as-is.

function oldHexColor(value: string): [number, number, number] {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (!match) throw new Error(`invalid retained hex color: ${value}`);
  const hex =
    match[1].length === 3 ? match[1].replace(/[0-9a-f]/gi, (digit) => digit + digit) : match[1];
  const packed = Number.parseInt(hex, 16);
  return [(packed >> 16) & 0xff, (packed >> 8) & 0xff, packed & 0xff];
}

function oldPaint(body: { text?: string; style?: { color?: string } }) {
  const st = body.style;
  if (st && st.color) return oldHexColor(st.color);
  return null;
}

/** What a body looks like after the wire: JSON out, JSON in. */
const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

describe("mixed versions", () => {
  test("the payload this change replaces crashed an old build", () => {
    // What a build between #1154 and this change sent for Accent, and for a pair.
    expect(() => oldPaint({ text: "hi", style: { color: "accent" } })).toThrow(
      "invalid retained hex color: accent",
    );
    expect(() => oldPaint({ text: "hi", style: { color: "#336699/#88aadd" } })).toThrow();
  });

  test("new sender → old build: a plain hex, painted, no throw", () => {
    for (const color of [
      Color.accent,
      Color.adaptive("#336699", "#88aadd"),
      Color.hex("#aa0000"),
      Color.theme("danger"),
    ]) {
      const body = wire({ text: "hi", style: outgoingMessageStyle(styleFor(color)) });
      expect(body.style?.color).toMatch(/^#[0-9a-f]{6}$/);
      expect(() => oldPaint(body)).not.toThrow();
    }
    expect(
      oldPaint(wire({ text: "hi", style: outgoingMessageStyle(styleFor(Color.accent)) })),
    ).toEqual([0x28, 0x46, 0x8c]);
  });

  test("new sender with a colour it could not resolve → old build shows it uncoloured", () => {
    const style = outgoingMessageStyle(messageStyleOf({ ...plain, color: Color.accent }, () => ""));
    expect(style).toEqual({ themeColor: "accent" });
    expect(oldPaint(wire({ text: "hi", style }))).toBeNull();
  });

  test("old sender (hex only) → new build: the hex", () => {
    const body = sanitizeMessageBody(wire({ text: "hi", style: { bold: true, color: "#FF0000" } }));
    expect(body).toEqual({ text: "hi", style: { bold: true, color: "#ff0000" } });
    expect(messageColorOf(body.style)?.toString()).toBe("#ff0000");
  });

  test("new sender → new build: the Color text wins and stays a live token", () => {
    for (const color of [
      Color.accent,
      Color.adaptive("#336699", "#88aadd"),
      Color.hex("#aa0000"),
    ]) {
      const sent: MessageStyle | undefined = outgoingMessageStyle(styleFor(color));
      const body = sanitizeMessageBody(wire({ text: "hi", style: sent }));
      expect(body.style).toEqual(sent);
      expect(messageColorOf(body.style)?.equals(color)).toBe(true);
    }
  });

  test("a stored line keeps both keys through the body validator", () => {
    const body = sanitizeMessageBody({
      text: "hi",
      style: { color: "#28468c", themeColor: "accent" },
    });
    expect(body.style).toEqual({ color: "#28468c", themeColor: "accent" });
  });
});
