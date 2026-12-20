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

export { meetingText } from "../../sdk/system/meeting-text.ts";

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

// ── smileys ─────────────────────────────────────────────────────────────
// Emoticon shortcode → Yoremoji Unicode character (rendered via fonts/Yoremoji.ttf).
// Substitution is render-only; the underlying text survives in the message body.
export const SHORTCODE_TO_EMOJI: Record<string, string> = {
  ":-)": "🙂",
  ":)": "🙂",
  ":-(": "🙁",
  ":(": "🙁",
  ":-D": "😄",
  ":D": "😄",
  ":-P": "😛",
  ":P": "😛",
  ":p": "😛",
  ";-)": "😉",
  ";)": "😉",
  "<3": "🧡",
  "B-)": "😎",
  "B)": "😎",
};

export const DEFAULT_SMILEY_EMOJI = "😊";

// The expressive emoji shown in the picker grid.
export const PICKER_EMOJI: ReadonlyArray<{ code: string; emoji: string; label: string }> = [
  { code: ":)", emoji: "🙂", label: "Smile" },
  { code: ":(", emoji: "🙁", label: "Frown" },
  { code: ":D", emoji: "😄", label: "Big smile" },
  { code: ":P", emoji: "😛", label: "Tongue out" },
  { code: ";)", emoji: "😉", label: "Wink" },
  { code: "<3", emoji: "🧡", label: "Heart" },
  { code: "B)", emoji: "😎", label: "Sunglasses" },
];

const SMILEY_SORTED = Object.keys(SHORTCODE_TO_EMOJI).sort((a, b) => b.length - a.length);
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
    const [full, name] = m;
    if (full && name) yield { index: m.index, length: full.length, name };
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
// Text widget (smileys render via fonts/Yoremoji.ttf).
export type MsgToken =
  | { kind: "text"; text: string }
  | { kind: "smiley"; code: string; emoji: string }
  | { kind: "mention"; name: string; self: boolean };

export type SmileyToken =
  | { kind: "text"; text: string }
  | { kind: "smiley"; code: string; emoji: string };

// Split a plain text run into text + smiley tokens.
export function smileyTokens(text: string): SmileyToken[] {
  const out: SmileyToken[] = [];
  if (!text) return out;
  let last = 0;
  for (const m of text.matchAll(SMILEY_RE)) {
    const idx = m.index;
    if (idx > last) out.push({ kind: "text", text: text.slice(last, idx) });
    out.push({
      kind: "smiley",
      code: m[0],
      emoji: SHORTCODE_TO_EMOJI[m[0]] || DEFAULT_SMILEY_EMOJI,
    });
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
