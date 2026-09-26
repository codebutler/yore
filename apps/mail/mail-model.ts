// mail-model.ts — Mail's pure, browser-free logic: pubkey shortening, relative
// timestamps, the from/to column text, and the reply/forward body builders. No
// DOM, no VFS, no network — imported by the view/index and the compose view, and
// exercised headless by mail-model.test.ts. The transport/store/identity live in
// the shared sdk/system/mail/internal/ service dir (consumed by Calendar too) and stay .js.

export interface MailEnvelope {
  v?: number;
  msgId?: string;
  from?: string;
  fromName?: string;
  to?: string;
  toName?: string;
  subject?: string;
  body?: string;
  sentAt?: number;
  readAt?: number;
  attempts?: number;
  kind?: string;
  [k: string]: unknown;
}

export interface MailItem {
  id: string;
  envelope: MailEnvelope;
}

export type MailFolder = "Inbox" | "Outbox" | "Sent" | "Drafts";

export function shortPub(p: string | undefined | null): string {
  if (!p) return "";
  return p.slice(0, 12) + "…";
}

// The list's leading column: sender in Inbox, "To: <recipient>" elsewhere.
export function fromText(item: MailItem, folder: string): string {
  const env = item.envelope;
  return folder === "Inbox"
    ? env.fromName || shortPub(env.from)
    : "To: " + (env.toName || shortPub(env.to));
}

// Relative timestamp for the "Received" column ("just now" / "5m ago" / …).
// `nowMs` is injectable so the test isn't wall-clock-dependent.
export function relTime(ts: number | undefined, nowMs: number): string {
  if (!ts) return "";
  const diff = nowMs - ts;
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return mins + "m ago";
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return hrs + "h ago";
  const days = Math.floor(hrs / 24);
  if (days < 7) return days + "d ago";
  return new Date(ts).toLocaleDateString();
}

// "Re: <subject>" without double-prefixing.
export function replySubject(subject: string | undefined): string {
  const s = subject || "";
  return s.startsWith("Re: ") ? s : "Re: " + s;
}

// "Fwd: <subject>" without double-prefixing.
export function forwardSubject(subject: string | undefined): string {
  const s = subject || "";
  return s.startsWith("Fwd: ") ? s : "Fwd: " + s;
}

// The quoted reply body (attribution line + `> `-prefixed original).
export function replyBody(env: MailEnvelope, whenText: string): string {
  const quoted = (env.body || "")
    .split("\n")
    .map((l) => "> " + l)
    .join("\n");
  const who = env.fromName || shortPub(env.from);
  return "\n\nOn " + whenText + ", " + who + " wrote:\n" + quoted;
}

// The forwarded-message body (header block + original).
export function forwardBody(env: MailEnvelope, whenText: string): string {
  const header =
    "---------- Forwarded message ----------\nFrom: " +
    (env.fromName || "") +
    " <" +
    (env.from || "") +
    ">\nDate: " +
    whenText +
    "\nSubject: " +
    (env.subject || "") +
    "\n\n";
  return header + (env.body || "");
}

export function isMailPubkey(s: string | undefined | null): boolean {
  return /^[0-9a-f]{64}$/.test(String(s || ""));
}
