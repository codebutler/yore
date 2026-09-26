// A chat message's body — its text plus the sender's text style — as it rides
// an IM or a room line, and the one serializer/validator both paths use.
//
// The style is inside the signed payload on both paths (an IM signs
// `{ msgId, body, ts, toPubkey }`, a room line signs `{ msgId, fromPubkey,
// screenName, body, ts }`), so the receiver must sanitize only AFTER verifying:
// verification is over the bytes the peer sent. Backfilled room history is not
// signed per message, which is why every ingress runs `sanitizeMessageBody`.
//
// Pure and dependency-light (only `sdk/std/color.ts`), so it loads headless
// under `bun test`.

import { Color } from "../../std/color.ts";

/** The composer's text style. Every field is optional; an unstyled line has none. */
export interface MessageStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** A `Color` in its text form (`accent`, `#336699`, `#336699/#88aadd`), never raw CSS. */
  color?: string;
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

/** The longest message text accepted from a peer; longer text is cut. */
export const MAX_MESSAGE_TEXT_LENGTH = 16_384;

const FLAGS = ["bold", "italic", "underline"] as const;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * The style to send for the composer's format, or undefined when the line is
 * unstyled (so an old peer sees exactly the body it always did).
 */
export function messageStyleOf(format: MessageFormat): MessageStyle | undefined {
  const style: MessageStyle = {};
  if (format.bold) style.bold = true;
  if (format.italic) style.italic = true;
  if (format.underline) style.underline = true;
  if (!format.color.equals(DEFAULT_MESSAGE_COLOR)) style.color = format.color.toString();
  return Object.keys(style).length ? style : undefined;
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
  const color = Object.hasOwn(raw, "color") ? raw.color : undefined;
  if (typeof color === "string" && color.length <= MAX_STYLE_COLOR_LENGTH) {
    const parsed = Color.parse(color);
    if (parsed) style.color = parsed.toString();
  }
  return Object.keys(style).length ? style : undefined;
}

/**
 * A peer's message body reduced to its known fields. Never fails: a body that
 * is not an object reads as empty text, and a malformed style is dropped while
 * the text still shows.
 */
export function sanitizeMessageBody(raw: unknown): MessageBody {
  if (!isRecord(raw)) return { text: "" };
  const text = Object.hasOwn(raw, "text") && typeof raw.text === "string" ? raw.text : "";
  const body: MessageBody = { text: text.slice(0, MAX_MESSAGE_TEXT_LENGTH) };
  if (Object.hasOwn(raw, "action") && raw.action === true) body.action = true;
  const style = sanitizeMessageStyle(Object.hasOwn(raw, "style") ? raw.style : undefined);
  if (style) body.style = style;
  return body;
}
