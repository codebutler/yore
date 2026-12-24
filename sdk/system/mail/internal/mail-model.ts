// mail-model.ts — Mail's pure, browser-free logic: pubkey shortening, relative
// timestamps, the from/to column text, and the reply/forward body builders. No
// DOM, no VFS, no network — imported by the Mail app's view/index and by this
// service's store/protocol (the envelope shape), and exercised headless by
// mail-model.test.ts.

import type { SignedProof } from "../../proof.ts";

/** A message as it is stored and travels: flat, with the transport's own
 *  fields (sig, attempts, lastAttemptAt) beside the letter's. Programs see
 *  `MailEnvelope` (publicEnvelope). */
export interface StoredEnvelope {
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
  proof?: SignedProof;
  /** What a letter between apps has in its file in place of `body`, `sig` and
   *  `proof` (letter-seal.ts). In memory: empty once it was opened. */
  sealed?: string;
  [k: string]: unknown;
}

/** Whether it is sealed and was not opened: it is there, and cannot be read. */
export function isLocked(letter: StoredEnvelope): boolean {
  return !!letter.sealed;
}

/** Whether one app sent it to another. One that was sealed as such stays so. */
export function isForApps(letter: StoredEnvelope): boolean {
  return !!letter.kind || letter.sealed !== undefined;
}

/** A letter: who sent it to whom, its subject and body, and when. */
export interface MailEnvelope {
  /** Its id, the same on every copy (sender's Outbox, recipient's Inbox). */
  readonly msgId: string;
  /** The sender's public key ("" for the desktop's own welcome letter). */
  readonly from: string;
  /** The sender's screen name when it was sent. */
  readonly fromName: string;
  /** The recipient's public key. */
  readonly to: string;
  /** The recipient's name, as the sender knew it. */
  readonly toName: string;
  /** The subject line. */
  readonly subject: string;
  /** The body text; empty unless `bodyState` is "open". */
  readonly body: string;
  /**
   * Whether `body` is the letter's text: "open"; "withheld" for a letter
   * between apps (it has a `kind`), whose text only an app that declares the
   * kind is given; "sealed" when it was sealed with another identity and
   * cannot be opened here.
   */
  readonly bodyState: "open" | "withheld" | "sealed";
  /** When it was sent (a draft: when it was last saved), in milliseconds since 1970. */
  readonly sentAt: number;
  /** When it was first read here, or null while unread. */
  readonly readAt: number | null;
  /** What it is for a program that sent it (Calendar's "calendar-invite"), or null for a letter. */
  readonly kind: string | null;
  /**
   * How many times delivery has been tried (an Outbox letter; 0 elsewhere).
   *
   * @wren-int
   */
  readonly attempts: number;
}

/** A message in a mailbox folder. */
export interface MailItem {
  /** Its id in the mailbox (the file's id in mail's data folder). */
  readonly id: string;
  /** The letter. */
  readonly envelope: MailEnvelope;
}

/** The letter a stored message holds. */
export function publicEnvelope(s: StoredEnvelope): MailEnvelope {
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  return {
    msgId: text(s.msgId),
    from: text(s.from),
    fromName: text(s.fromName),
    to: text(s.to),
    toName: text(s.toName),
    subject: text(s.subject),
    body: isLocked(s) ? "" : text(s.body),
    bodyState: isLocked(s) ? "sealed" : "open",
    sentAt: typeof s.sentAt === "number" ? s.sentAt : 0,
    readAt: typeof s.readAt === "number" && s.readAt > 0 ? s.readAt : null,
    kind: typeof s.kind === "string" && s.kind ? s.kind : null,
    attempts: typeof s.attempts === "number" ? s.attempts : 0,
  };
}

/** A mailbox folder. */
export type MailFolder = "Inbox" | "Outbox" | "Sent" | "Drafts";

/**
 * A public key shortened for a list: its first 12 hex digits and an ellipsis.
 *
 * @example
 * ```wren
 * import "system/mail" for Mail
 * System.print(Mail.shortPub("0123456789abcdef" * 4)) //> 0123456789ab…
 * ```
 */
export function shortPub(p: string | undefined | null): string {
  if (!p) return "";
  return p.slice(0, 12) + "…";
}

/** A message list's leading column: the sender in the Inbox, "To: <recipient>" in any other folder. */
export function fromText(item: MailItem, folder: MailFolder): string {
  const env = item.envelope;
  return folder === "Inbox"
    ? env.fromName || shortPub(env.from)
    : "To: " + (env.toName || shortPub(env.to));
}

/**
 * How long ago `ts` was, as a list shows it: "just now", "5m ago", "3h ago", "2d ago", then the date ("" for 0).
 *
 * `nowMs` is the time to measure from (pass the clock's now).
 *
 * @example
 * ```wren
 * import "system/mail" for Mail
 * System.print(Mail.relTime(1000, 1000 + 5 * 60000)) //> 5m ago
 * ```
 */
export function relTime(ts: number, nowMs: number): string {
  if (!ts) return "";
  const diff = nowMs - ts;
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return String(mins) + "m ago";
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return String(hrs) + "h ago";
  const days = Math.floor(hrs / 24);
  if (days < 7) return String(days) + "d ago";
  return new Date(ts).toLocaleDateString();
}

/**
 * A reply's subject: "Re: " before it, once.
 *
 * @example
 * ```wren
 * import "system/mail" for Mail
 * System.print(Mail.replySubject("Re: lunch")) //> Re: lunch
 * ```
 */
export function replySubject(subject: string | undefined): string {
  const s = subject || "";
  return s.startsWith("Re: ") ? s : "Re: " + s;
}

/** A forward's subject: "Fwd: " before it, once. */
export function forwardSubject(subject: string | undefined): string {
  const s = subject || "";
  return s.startsWith("Fwd: ") ? s : "Fwd: " + s;
}

/** Custom-kind bodies are program payloads, not text to quote into a letter. */
function quotableBody(env: MailEnvelope): string {
  return env.kind ? "" : env.body || "";
}

/** A reply's body: attribution and quoted text for an ordinary letter; custom-kind payloads are omitted. */
export function replyBody(env: MailEnvelope, whenText: string): string {
  const body = quotableBody(env);
  const quoted = body
    .split("\n")
    .map((l) => "> " + l)
    .join("\n");
  const who = env.fromName || shortPub(env.from);
  return "\n\nOn " + whenText + ", " + who + " wrote:" + (body ? "\n" + quoted : "");
}

/** A forward's body: a "Forwarded message" header, then ordinary letter text if present. */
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
  return header + quotableBody(env);
}

/**
 * Whether `s` is a mail address: a public key of 64 lowercase hex digits.
 *
 * @example
 * ```wren
 * import "system/mail" for Mail
 * System.print(Mail.isMailPubkey("ab" * 32)) //> true
 * System.print(Mail.isMailPubkey("ada")) //> false
 * ```
 */
export function isMailPubkey(s: string | undefined | null): boolean {
  return /^[0-9a-f]{64}$/.test(s || "");
}

/** An Inbox deduplication key scoped to one sender. */
export function inboxLetterKey(from: string, msgId: string): string {
  return `${from}:${msgId}`;
}
