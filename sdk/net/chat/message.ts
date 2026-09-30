// A chat message's body — its text plus the sender's text style — as it rides
// an IM or a room line, and the one serializer/validator both paths use.
//
// The body rides inside the signed envelope on both paths (an IM signs
// `{ msgId, body, ts, toPubkey }`, a room line signs `{ msgId, fromPubkey,
// screenName, body, ts }`), and the receiver sanitizes only AFTER verifying.
// (The canonical form, `JSON.stringify(payload, sortedTopLevelKeys)`, uses the
// key list as an allow-list at every depth, so the body's own keys are not in
// the signed bytes — an extra style key never breaks a peer's verification.)
// Backfilled room history is not signed per message, which is why every
// ingress runs `sanitizeMessageBody`.
//
// ## The colour's two keys
//
// A colour is a `Color` (a theme token, a hex or a light/dark pair), but Buzz
// builds from before the `Color` value (before e728bd771, #1154) painted
// `style.color` with the toolkit's `hexColor`, which THROWS on anything that is
// not `#rgb`/`#rrggbb` (`/^#([0-9a-f]{3}|[0-9a-f]{6})$/i`, sdk/gui's widget.ts
// at e728bd771^). Their render path was simply
// `if (st.color) span.foreground(hexColor(st.color))` (im-window-view.ts `bodySpan`,
// chat-room-view.ts's room line). So on the wire:
//
// - `color` is always a plain `#rrggbb` — the colour as the sender saw it —
//   the only thing an old build can read.
// - `themeColor` carries the `Color` text when it is a token or a pair, so a
//   current reader paints it in its OWN theme (it follows dark mode and the
//   accent); it is absent for a fixed hex, whose wire form is unchanged.
//
// A reader prefers `themeColor` and falls back to `color`, which still accepts
// any Color text (builds between #1154 and this change sent a token there). A
// token this build does not know (a future one) fails to parse and falls back
// to the sender's hex instead of to no colour.
//
// Pure and dependency-light (only `sdk/std/color.ts`), so it loads headless
// under `bun test`.

import { Color, normalizeHex } from "../../std/color.ts";

/** The composer's text style. Every field is optional; an unstyled line has none. */
export interface MessageStyle {
  /** Bold text. */
  bold?: boolean;
  /** Italic text. */
  italic?: boolean;
  /** Underlined text. */
  underline?: boolean;
  /**
   * The colour as `#rrggbb`, what builds from before the `Color` value read.
   * On the wire it is always a plain hex; from a stored line or an older
   * current build it may be any `Color` text (`accent`, `#336699/#88aadd`).
   * Never raw CSS.
   */
  color?: string;
  /**
   * The colour's `Color` text when it is a theme token or a light/dark pair
   * (`accent`, `#336699/#88aadd`), which a current reader prefers over
   * `color` so it paints in the reader's theme. Absent for a fixed hex.
   */
  themeColor?: string;
}

/** A chat message's text and styling, as it rides an IM or room payload. */
export interface MessageBody {
  text?: string;
  style?: MessageStyle;
  action?: boolean;
}

/** The composer's toggles, as the format toolbar holds them. */
export interface MessageFormat {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  color: Color;
}

/** The composer's default text colour; a line in it carries no colour at all. */
export const DEFAULT_MESSAGE_COLOR: Color = Color.hex("#000000");

/** The longest colour text accepted from a peer (an adaptive pair is 15). */
export const MAX_STYLE_COLOR_LENGTH = 32;

const FLAGS = ["bold", "italic", "underline"] as const;

/** What a build from before the `Color` value can paint: a plain `#rrggbb`. */
const WIRE_HEX = /^#[0-9a-f]{6}$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * The style to send for the composer's format, or undefined when the line is
 * unstyled (so an old peer sees exactly the body it always did). `resolveHex`
 * is the hex a colour paints for the sender right now (the toolkit's
 * `resolveColorHex` in the composer's environment): it is the `color` an old
 * build reads, while a theme token or a pair also rides as `themeColor`.
 */
export function messageStyleOf(
  format: MessageFormat,
  resolveHex: (color: Color) => string,
): MessageStyle | undefined {
  const style: MessageStyle = {};
  if (format.bold) style.bold = true;
  if (format.italic) style.italic = true;
  if (format.underline) style.underline = true;
  const color = format.color;
  if (!color.equals(DEFAULT_MESSAGE_COLOR)) {
    if (!color.isTheme && !color.isAdaptive) {
      style.color = color.light;
    } else {
      const hex = normalizeHex(resolveHex(color));
      if (hex) style.color = hex;
      style.themeColor = color.toString();
    }
  }
  return Object.keys(style).length ? style : undefined;
}

/** A peer's colour text in canonical form, or undefined when it is not `Color` text. */
function colorText(raw: Record<string, unknown>, key: "color" | "themeColor"): string | undefined {
  const value = Object.hasOwn(raw, key) ? raw[key] : undefined;
  if (typeof value !== "string" || value.length > MAX_STYLE_COLOR_LENGTH) return undefined;
  return Color.parse(value)?.toString();
}

/**
 * A peer's style reduced to what Buzz draws, or undefined. Reads only the known
 * keys (unknown ones are dropped), takes a flag only when it is a real `true`,
 * and keeps a colour only when it parses as a `Color` — stored in its canonical
 * text form, never the peer's string.
 */
export function sanitizeMessageStyle(raw: unknown): MessageStyle | undefined {
  if (!isRecord(raw)) return undefined;
  const style: MessageStyle = {};
  for (const flag of FLAGS) {
    if (Object.hasOwn(raw, flag) && raw[flag] === true) style[flag] = true;
  }
  const color = colorText(raw, "color");
  if (color) style.color = color;
  const themeColor = colorText(raw, "themeColor");
  if (themeColor) style.themeColor = themeColor;
  return Object.keys(style).length ? style : undefined;
}

/**
 * A style as it may go on the wire: sanitized, with `color` a plain `#rrggbb`
 * or absent. Every send funnels through it, so no caller can put a token or a
 * pair where a build from before the `Color` value would throw on it; a
 * non-hex `color` with no `themeColor` moves there (old builds then show the
 * line uncoloured, current ones in the colour).
 */
export function outgoingMessageStyle(raw: unknown): MessageStyle | undefined {
  const style = sanitizeMessageStyle(raw);
  if (!style?.color || WIRE_HEX.test(style.color)) return style;
  if (!style.themeColor) style.themeColor = style.color;
  delete style.color;
  return style;
}

/**
 * The colour a style paints, or null for the default: `themeColor` when it
 * parses, else `color`. Never throws, whatever a peer sent.
 */
export function messageColorOf(raw: unknown): Color | null {
  const style = sanitizeMessageStyle(raw);
  if (!style) return null;
  for (const text of [style.themeColor, style.color]) {
    const color = text ? Color.parse(text) : null;
    if (color) return color;
  }
  return null;
}

/**
 * A peer's message body reduced to its known fields. Never fails: a body that
 * is not an object reads as empty text, and a malformed style is dropped while
 * the text still shows.
 */
export function sanitizeMessageBody(raw: unknown): MessageBody {
  if (!isRecord(raw)) return { text: "" };
  const text = Object.hasOwn(raw, "text") && typeof raw.text === "string" ? raw.text : "";
  const body: MessageBody = { text };
  if (Object.hasOwn(raw, "action") && raw.action === true) body.action = true;
  const style = sanitizeMessageStyle(Object.hasOwn(raw, "style") ? raw.style : undefined);
  if (style) body.style = style;
  return body;
}
