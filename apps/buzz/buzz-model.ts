// buzz-model.ts — pure, DOM-free helpers for the Buzz chat app: status
// label/colour/phrase tables, receipt→glyph mapping, warning-decay maths,
// storage scope keys, and the smiley + @-mention tokenisers that the toolkit
// views render as widgets. No DOM, no storage, no network — bun-test-light so
// the leaf logic is unit-tested headless (buzz-model.test.ts).

// ── status ──────────────────────────────────────────────────────────────
export const STATUS_LABEL: Record<string, string> = {
  available: "Available",
  away: "Away",
  idle: "Idle",
  invisible: "Invisible",
  offline: "Offline",
};

// Buddy-row status dot colour bucket (green = online, yellow = away/idle).
export const STATUS_COLOR: Record<string, "green" | "yellow" | "gray"> = {
  available: "green",
  away: "yellow",
  idle: "yellow",
  invisible: "gray",
  offline: "gray",
};

// System-row phrasing when a buddy's status flips in an open IM window.
export const STATUS_PHRASE: Record<string, string> = {
  available: "is available",
  away: "has gone away",
  idle: "is idle",
  invisible: "has signed off",
  offline: "has signed off",
};

export function statusPhrase(next: string): string {
  return STATUS_PHRASE[next] || "is now " + next;
}

/** Buddy-list wording for a current meeting, using real local wall time. */
export function meetingText(
  until: number,
  label: string | null | undefined,
  nowMs: number,
): string {
  if (!Number.isFinite(until) || until <= nowMs) return "";
  const end = new Date(until);
  const today = new Date(nowMs);
  const sameDay =
    end.getFullYear() === today.getFullYear() &&
    end.getMonth() === today.getMonth() &&
    end.getDate() === today.getDate();
  const time = end.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const day = sameDay ? "" : end.toLocaleDateString("en-US", { weekday: "short" }) + " ";
  const clean = typeof label === "string" ? label.trim().slice(0, 80) : "";
  return clean ? `${clean} · until ${day}${time}` : `In a meeting until ${day}${time}`;
}

// Receipt state → pixelarticons glyph class (bare name; the Glyph/Icon widget
// prepends `px-`, so we return the suffix without the px- prefix).
export function receiptGlyph(state: string | null | undefined): string {
  if (state === "read") return "check-double";
  if (state === "delivered") return "check";
  if (state === "pending") return "clock";
  return "more-h";
}

// ── warnings decay ──────────────────────────────────────────────────────
const WARN_HOUR = 3_600_000;
const WARN_DECAY_HOURS = 10;
const WARN_PER = 10;

// Sum the (linearly-decaying, 10-hour) contribution of each witnessed warn
// record, clamped to 0..100. Mirrors warnings.js's warnLevel maths exactly so
// the buddy-list badge and the Get-Info panel agree.
export function warnDecayLevel(records: Array<{ ts: number }>, now: number): number {
  let level = 0;
  for (const r of records) {
    const ageHours = (now - r.ts) / WARN_HOUR;
    if (ageHours >= WARN_DECAY_HOURS) continue;
    level += WARN_PER * Math.max(0, 1 - ageHours / WARN_DECAY_HOURS);
  }
  return Math.min(100, Math.round(level));
}

// ── storage scope keys ──────────────────────────────────────────────────
export function imScope(pubkey: string): string {
  return "dm:" + pubkey;
}
export function roomScope(slug: string): string {
  return "room:" + slug;
}

// ── smileys ─────────────────────────────────────────────────────────────
// Emoticon shortcode → vendored Dotto Emoji SVG. Substitution is render-only;
// the underlying text survives in the message body.
const DOTTO = "img/icons/dotto/";

export const SHORTCODE_TO_IMG: Record<string, string> = {
  ":-)": DOTTO + "slightly_smiling_face.svg",
  ":)": DOTTO + "slightly_smiling_face.svg",
  ":-(": DOTTO + "slightly_frowning_face.svg",
  ":(": DOTTO + "slightly_frowning_face.svg",
  ":-D": DOTTO + "grinning_face_with_smiling_eyes.svg",
  ":D": DOTTO + "grinning_face_with_smiling_eyes.svg",
  ":-P": DOTTO + "face_with_tongue.svg",
  ":P": DOTTO + "face_with_tongue.svg",
  ":p": DOTTO + "face_with_tongue.svg",
  ";-)": DOTTO + "winking_face.svg",
  ";)": DOTTO + "winking_face.svg",
  "<3": DOTTO + "orange_heart.svg",
  "B-)": DOTTO + "smiling_face_with_sunglasses.svg",
  "B)": DOTTO + "smiling_face_with_sunglasses.svg",
};

export const DEFAULT_SMILEY_SRC = DOTTO + "smiling_face_with_smiling_eyes.svg";

// The expressive emoji shown in the picker grid.
export const PICKER_EMOJI: ReadonlyArray<{ code: string; src: string; label: string }> = [
  { code: ":)", src: DOTTO + "slightly_smiling_face.svg", label: "Smile" },
  { code: ":(", src: DOTTO + "slightly_frowning_face.svg", label: "Frown" },
  { code: ":D", src: DOTTO + "grinning_face_with_smiling_eyes.svg", label: "Big smile" },
  { code: ":P", src: DOTTO + "face_with_tongue.svg", label: "Tongue out" },
  { code: ";)", src: DOTTO + "winking_face.svg", label: "Wink" },
  { code: "<3", src: DOTTO + "orange_heart.svg", label: "Heart" },
  { code: "B)", src: DOTTO + "smiling_face_with_sunglasses.svg", label: "Sunglasses" },
];

const SMILEY_SORTED = Object.keys(SHORTCODE_TO_IMG).sort((a, b) => b.length - a.length);
function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
const SMILEY_RE = new RegExp("(" + SMILEY_SORTED.map(escapeRegex).join("|") + ")", "g");

// ── @-mentions ──────────────────────────────────────────────────────────
// `@name` at a word boundary; the lookbehind keeps the boundary out of the
// capture so .index points at `@`.
export const MENTION_RE = /(?<=^|[^A-Za-z0-9_])@([A-Za-z0-9_]+)/g;

export function* iterMentions(
  text: string,
): Generator<{ index: number; length: number; name: string }> {
  if (!text) return;
  MENTION_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MENTION_RE.exec(text)) !== null) {
    yield { index: m.index, length: m[0].length, name: m[1] };
  }
}

export function containsMentionOf(text: string, screenName: string): boolean {
  if (!text || !screenName) return false;
  const target = screenName.toLowerCase();
  for (const m of iterMentions(text)) {
    if (m.name.toLowerCase() === target) return true;
  }
  return false;
}

// ── message tokenisation ────────────────────────────────────────────────
// A message renders as a run of tokens. Text runs may still contain smileys;
// mention runs are whole `@name` chips. The toolkit view maps each token to a
// Span / Image / mention-Span widget.
export type MsgToken =
  | { kind: "text"; text: string }
  | { kind: "smiley"; code: string; src: string }
  | { kind: "mention"; name: string; self: boolean };

export type SmileyToken =
  | { kind: "text"; text: string }
  | { kind: "smiley"; code: string; src: string };

// Split a plain text run into text + smiley tokens.
export function smileyTokens(text: string): SmileyToken[] {
  const out: SmileyToken[] = [];
  if (!text) return out;
  let last = 0;
  for (const m of text.matchAll(SMILEY_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push({ kind: "text", text: text.slice(last, idx) });
    out.push({ kind: "smiley", code: m[0], src: SHORTCODE_TO_IMG[m[0]] || DEFAULT_SMILEY_SRC });
    last = idx + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

// Full message tokenisation: mentions split first (so the whole `@name` is a
// chip), smileys applied within the surrounding text runs. `selfName` marks
// mentions of the local user for the distinct self-highlight.
export function messageTokens(text: string, selfName: string | null = null): MsgToken[] {
  const out: MsgToken[] = [];
  if (!text) return out;
  const me = selfName ? selfName.toLowerCase() : null;
  let cursor = 0;
  for (const m of iterMentions(text)) {
    if (m.index > cursor) out.push(...smileyTokens(text.slice(cursor, m.index)));
    out.push({ kind: "mention", name: m.name, self: me != null && m.name.toLowerCase() === me });
    cursor = m.index + m.length;
  }
  if (cursor < text.length) out.push(...smileyTokens(text.slice(cursor)));
  return out;
}

// Short clock label (HH:MM) for a message timestamp.
export function clockLabel(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
