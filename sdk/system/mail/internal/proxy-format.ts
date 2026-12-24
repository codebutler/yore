// proxy-format.ts — Pure RFC 5322 / SMTP / IMAP formatting & parsing helpers
// for the Mail yore6 proxy plugin. Headless-safe, no DOM/VFS/network.

import type { MailFolder, MailItem } from "./mail-model.ts";
import { IDENTITY_YORE, isYore6Address, matches } from "../../vnet/internal/yore6-addr.ts";

export const MAIL_ZONE = "mail.internal";
export const MAX_SMTP_DATA_BYTES = 1024 * 1024; // 1 MiB

const PUBKEY_RE = /^[0-9a-f]{64}$/i;
const NAME_PUBKEY_RE = /^(.+)-([0-9a-f]{64})$/i;

export interface MailProxyPeer {
  pubkey: string;
  screenName: string;
}

export interface MailProxyFacade {
  ownIdentity(): MailProxyPeer | null;
  peers(): MailProxyPeer[];
  list(folder: MailFolder): Promise<MailItem[]>;
  markRead(id: string): Promise<void>;
  saveDraft(draft: {
    to?: string;
    toName?: string;
    subject?: string;
    body?: string;
  }): Promise<string>;
  send(letter: {
    to: string;
    toName?: string;
    subject?: string;
    body?: string;
  }): Promise<{ id: string; msgId: string }>;
  connect?(): Promise<void>;
}

export interface ParsedMailAddress {
  displayName: string;
  localPart: string;
  domain: string;
  pubkey: string | null;
}

/**
 * Parse an SMTP/RFC 5322 address such as:
 *   `<a1b2...89@mail.internal>`
 *   `Alice <alice-a1b2...89@mail.internal>`
 *   `alice@mail.internal`
 *   `<a1b2...89>`
 */
export function parseMailAddress(raw: string): ParsedMailAddress | null {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;

  let displayName = "";
  let addr = trimmed;
  const angleMatch = /^(.*)<([^<>]*)>/.exec(trimmed);
  if (angleMatch) {
    displayName = (angleMatch[1] ?? "")
      .trim()
      .replace(/^"(.*)"$/, "$1")
      .trim();
    addr = (angleMatch[2] ?? "").trim();
  }
  if (!addr) return null;

  const at = addr.lastIndexOf("@");
  const localPart = (at >= 0 ? addr.slice(0, at) : addr).trim();
  const domain = (at >= 0 ? addr.slice(at + 1) : MAIL_ZONE).trim().toLowerCase();
  if (!localPart) return null;

  let pubkey: string | null = null;
  if (PUBKEY_RE.test(localPart)) {
    pubkey = localPart.toLowerCase();
  } else {
    const m = NAME_PUBKEY_RE.exec(localPart);
    if (m?.[2]) {
      pubkey = m[2].toLowerCase();
      if (!displayName && m[1]) displayName = m[1];
    }
  }

  return { displayName, localPart, domain, pubkey };
}

export type RecipientResolution =
  | { ok: true; pubkey: string; name: string }
  | { ok: false; code: number; message: string };

/**
 * Resolve an SMTP RCPT TO address against known peers + self, honoring yore6
 * destination verification when `destAddr` is in the yore6 /48.
 */
export function resolveRecipient(
  rawAddr: string,
  peers: readonly MailProxyPeer[],
  self: MailProxyPeer | null,
  destAddr: string,
): RecipientResolution {
  const parsed = parseMailAddress(rawAddr);
  if (!parsed) {
    return { ok: false, code: 501, message: "5.1.3 Bad recipient address syntax" };
  }

  const yore6 = Boolean(destAddr && isYore6Address(destAddr));
  const allCandidates: MailProxyPeer[] = [];
  const seenKeys = new Set<string>();
  const addCandidate = (p: MailProxyPeer | null) => {
    if (!p || !PUBKEY_RE.test(p.pubkey)) return;
    const key = p.pubkey.toLowerCase();
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    allCandidates.push({ pubkey: key, screenName: p.screenName || "" });
  };
  addCandidate(self);
  for (const p of peers) addCandidate(p);

  if (parsed.pubkey) {
    if (yore6 && !matches(IDENTITY_YORE, parsed.pubkey, destAddr)) {
      return {
        ok: false,
        code: 550,
        message: "5.7.1 Recipient pubkey does not match yore6 destination",
      };
    }
    const known = allCandidates.find((c) => c.pubkey === parsed.pubkey);
    return {
      ok: true,
      pubkey: parsed.pubkey,
      name: parsed.displayName || known?.screenName || "",
    };
  }

  const wanted = parsed.localPart.toLowerCase();
  const matching = allCandidates.filter((c) => {
    if (yore6 && !matches(IDENTITY_YORE, c.pubkey, destAddr)) return false;
    return c.screenName.trim().toLowerCase() === wanted;
  });

  if (matching.length === 1) {
    const hit = matching[0];
    if (hit) return { ok: true, pubkey: hit.pubkey, name: hit.screenName };
  }
  if (matching.length > 1) {
    return { ok: false, code: 550, message: "5.1.1 Ambiguous recipient; use pubkey address" };
  }

  // On a yore6 destination, if only one known peer matches the yore6 address
  // itself, allow addressing it by localpart when no name collision exists.
  if (yore6) {
    const byDest = allCandidates.filter((c) => matches(IDENTITY_YORE, c.pubkey, destAddr));
    if (byDest.length === 1 && byDest[0]) {
      return { ok: true, pubkey: byDest[0].pubkey, name: byDest[0].screenName };
    }
  }

  return { ok: false, code: 550, message: "5.1.1 User unknown" };
}

export interface ParsedRfc5322 {
  headers: Record<string, string>;
  subject: string;
  from: string;
  to: string;
  body: string;
}

/** Parse a raw RFC 5322 message (headers + blank line + body) with header unfolding. */
export function parseRfc5322(raw: string): ParsedRfc5322 {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const sep = normalized.indexOf("\n\n");
  const headerBlock = sep >= 0 ? normalized.slice(0, sep) : "";
  const body = sep >= 0 ? normalized.slice(sep + 2) : normalized;

  const headers: Record<string, string> = {};
  if (headerBlock) {
    const lines = headerBlock.split("\n");
    let currentKey = "";
    for (const line of lines) {
      if ((line.startsWith(" ") || line.startsWith("\t")) && currentKey) {
        headers[currentKey] = `${headers[currentKey] ?? ""} ${line.trim()}`;
        continue;
      }
      const colon = line.indexOf(":");
      if (colon <= 0) {
        currentKey = "";
        continue;
      }
      const key = line.slice(0, colon).trim().toLowerCase();
      const val = line.slice(colon + 1).trim();
      headers[key] = val;
      currentKey = key;
    }
  }

  return {
    headers,
    subject: headers.subject ?? "",
    from: headers.from ?? "",
    to: headers.to ?? "",
    body,
  };
}

function sanitizeHeaderValue(value: string): string {
  return (value || "").replace(/[\r\n]+/g, " ").trim();
}

function formatMailboxHeader(name: string, pubkey: string): string {
  const addr = pubkey ? `${pubkey}@${MAIL_ZONE}` : `yore@${MAIL_ZONE}`;
  const cleanName = sanitizeHeaderValue(name).replace(/["\\]/g, "");
  return cleanName ? `"${cleanName}" <${addr}>` : `<${addr}>`;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** Format milliseconds as an RFC 2822 / 5322 UTC date string. */
export function formatRfc2822Date(ms: number): string {
  const d = new Date(ms || 0);
  const dow = DAYS[d.getUTCDay()] ?? "Thu";
  const day = String(d.getUTCDate()).padStart(2, "0");
  const mon = MONTHS[d.getUTCMonth()] ?? "Jan";
  const year = String(d.getUTCFullYear());
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  return `${dow}, ${day} ${mon} ${year} ${hh}:${mm}:${ss} +0000`;
}

/** Format milliseconds as an IMAP INTERNALDATE string (`"DD-Mon-YYYY HH:MM:SS +0000"`). */
export function formatImapDate(ms: number): string {
  const d = new Date(ms || 0);
  const day = String(d.getUTCDate()).padStart(2, "0");
  const mon = MONTHS[d.getUTCMonth()] ?? "Jan";
  const year = String(d.getUTCFullYear());
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  return `${day}-${mon}-${year} ${hh}:${mm}:${ss} +0000`;
}

/** What stands for a letter's text where it is not given. */
const NO_TEXT = {
  withheld: "This letter is for another app. Open it in Mail.",
  sealed: "This letter can't be opened. It belongs to another identity.",
};

/** Format a YorePost MailItem into a full CRLF-delimited RFC 5322 message. */
export function formatRfc5322(item: MailItem): string {
  const env = item.envelope;
  const msgId = sanitizeHeaderValue(env.msgId || item.id).replace(/[<>@\s]/g, "");
  const headers = [
    `From: ${formatMailboxHeader(env.fromName, env.from)}`,
    `To: ${formatMailboxHeader(env.toName, env.to)}`,
    `Subject: ${sanitizeHeaderValue(env.subject)}`,
    `Date: ${formatRfc2822Date(env.sentAt)}`,
    `Message-ID: <${msgId || "msg"}@${MAIL_ZONE}>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
  ];
  const text = env.bodyState === "open" ? env.body : NO_TEXT[env.bodyState];
  const bodyCrlf = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n/g, "\r\n");
  return `${headers.join("\r\n")}\r\n\r\n${bodyCrlf}`;
}

/** Split an RFC 5322 message into raw header block (with trailing CRLFCRLF) and body. */
export function splitRfc5322(raw: string): { headerBlock: string; body: string } {
  const idx = raw.indexOf("\r\n\r\n");
  if (idx < 0) return { headerBlock: `${raw}\r\n\r\n`, body: "" };
  return {
    headerBlock: raw.slice(0, idx + 4),
    body: raw.slice(idx + 4),
  };
}

/** Filter an RFC 5322 header block to only the requested field names (case-insensitive). */
export function extractHeaderFields(raw: string, fields: readonly string[]): string {
  const want = new Set(fields.map((f) => f.toLowerCase()));
  const { headerBlock } = splitRfc5322(raw);
  const lines = headerBlock.slice(0, -4).split("\r\n");
  const out: string[] = [];
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    if (want.has(key)) out.push(line);
  }
  return `${out.join("\r\n")}\r\n\r\n`;
}

function imapString(value: string | null | undefined): string {
  if (value == null) return "NIL";
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/[\r\n]+/g, " ");
  return `"${escaped}"`;
}

function imapAddressList(name: string, pubkey: string): string {
  const local = pubkey || "yore";
  return `((${name ? imapString(name) : "NIL"} NIL ${imapString(local)} ${imapString(MAIL_ZONE)}))`;
}

/** Build an IMAP4rev1 ENVELOPE parenthesized list for FETCH ENVELOPE. */
export function formatImapEnvelope(item: MailItem): string {
  const env = item.envelope;
  const msgId = sanitizeHeaderValue(env.msgId || item.id).replace(/[<>@\s]/g, "");
  const dateStr = imapString(formatRfc2822Date(env.sentAt));
  const subjStr = imapString(env.subject || "");
  const fromList = imapAddressList(env.fromName, env.from);
  const toList = imapAddressList(env.toName, env.to);
  const msgIdStr = imapString(`<${msgId || "msg"}@${MAIL_ZONE}>`);
  // (date subject from sender reply-to to cc bcc in-reply-to message-id)
  return `(${dateStr} ${subjStr} ${fromList} ${fromList} ${fromList} ${toList} NIL NIL NIL ${msgIdStr})`;
}
