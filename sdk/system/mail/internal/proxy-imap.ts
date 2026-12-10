// proxy-imap.ts — RFC 3501 IMAP4rev1 (port 143) server facade over the host's
// YorePost mailbox (Inbox, Sent, Outbox, Drafts). Headless-safe; takes
// MailProxyFacade via injection.

import type { ProxyConn } from "../../vnet/internal/proxy/types.ts";
import { connSurface } from "../../vnet/internal/services.ts";
import type { MailFolder, MailItem } from "./mail-model.ts";
import { IDENTITY_YORE, isYore6Address, matches } from "../../vnet/internal/yore6-addr.ts";
import {
  extractHeaderFields,
  formatImapDate,
  formatImapEnvelope,
  formatRfc5322,
  parseMailAddress,
  parseRfc5322,
  splitRfc5322,
  type MailProxyFacade,
} from "./proxy-format.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

const IMAP_MAILBOXES: readonly { imapName: string; folder: MailFolder }[] = [
  { imapName: "INBOX", folder: "Inbox" },
  { imapName: "Sent", folder: "Sent" },
  { imapName: "Outbox", folder: "Outbox" },
  { imapName: "Drafts", folder: "Drafts" },
];

function resolveMailbox(name: string): { imapName: string; folder: MailFolder } | null {
  const clean = name.replace(/^"(.*)"$/, "$1").trim();
  const lower = clean.toLowerCase();
  return (
    IMAP_MAILBOXES.find(
      (m) => m.imapName.toLowerCase() === lower || m.folder.toLowerCase() === lower,
    ) ?? null
  );
}

function matchImapWildcard(name: string, pattern: string): boolean {
  const cleanPat = pattern.replace(/^"(.*)"$/, "$1");
  if (!cleanPat || cleanPat === "*" || cleanPat === "%") return true;
  const escaped = cleanPat.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/[*%]/g, ".*");
  return new RegExp(`^${escaped}$`, "i").test(name);
}

/** Parse an IMAP sequence set like `1`, `1:3`, `1:*`, `2,4:6`, `*`. */
export function parseSequenceSet(spec: string, maxVal: number): Set<number> {
  const out = new Set<number>();
  if (maxVal <= 0) return out;
  for (const part of spec.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(":");
    if (colon < 0) {
      const n = trimmed === "*" ? maxVal : Number.parseInt(trimmed, 10);
      if (Number.isInteger(n) && n >= 1 && n <= maxVal) out.add(n);
    } else {
      const aRaw = trimmed.slice(0, colon).trim();
      const bRaw = trimmed.slice(colon + 1).trim();
      const a = aRaw === "*" ? maxVal : Number.parseInt(aRaw, 10);
      const b = bRaw === "*" ? maxVal : Number.parseInt(bRaw, 10);
      if (!Number.isInteger(a) || !Number.isInteger(b)) continue;
      const lo = Math.max(1, Math.min(a, b));
      const hi = Math.min(maxVal, Math.max(a, b));
      for (let i = lo; i <= hi; i++) out.add(i);
    }
  }
  return out;
}

/** Parse an IMAP command line respecting quoted strings and parenthesized groups. */
function splitImapTokens(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < line.length) {
    while (i < line.length && (line[i] === " " || line[i] === "\t")) i++;
    if (i >= line.length) break;
    const ch = line[i];
    if (ch === '"') {
      let val = "";
      i++;
      while (i < line.length && line[i] !== '"') {
        if (line[i] === "\\" && i + 1 < line.length) {
          i++;
          val += line[i] ?? "";
        } else {
          val += line[i] ?? "";
        }
        i++;
      }
      if (i < line.length && line[i] === '"') i++;
      out.push(val);
    } else if (ch === "(") {
      let depth = 0;
      const start = i;
      while (i < line.length) {
        if (line[i] === "(") depth++;
        else if (line[i] === ")") {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
        i++;
      }
      out.push(line.slice(start, i));
    } else {
      const start = i;
      while (i < line.length && line[i] !== " " && line[i] !== "\t") i++;
      out.push(line.slice(start, i));
    }
  }
  return out;
}

/** Parse the parenthesized or single FETCH item list (preserving BODY[...] sections). */
function parseFetchItems(spec: string): string[] {
  let inner = spec.trim();
  if (inner.startsWith("(") && inner.endsWith(")")) {
    inner = inner.slice(1, -1).trim();
  }
  const upper = inner.toUpperCase();
  if (upper === "ALL") return ["FLAGS", "INTERNALDATE", "RFC822.SIZE", "ENVELOPE"];
  if (upper === "FAST") return ["FLAGS", "INTERNALDATE", "RFC822.SIZE"];
  if (upper === "FULL") return ["FLAGS", "INTERNALDATE", "RFC822.SIZE", "ENVELOPE", "BODY[]"];

  const items: string[] = [];
  let i = 0;
  while (i < inner.length) {
    while (i < inner.length && /\s/.test(inner[i] ?? "")) i++;
    if (i >= inner.length) break;
    const start = i;
    let bracketDepth = 0;
    let parenDepth = 0;
    while (i < inner.length) {
      const c = inner[i];
      if (c === "[") bracketDepth++;
      else if (c === "]") bracketDepth = Math.max(0, bracketDepth - 1);
      else if (c === "(") parenDepth++;
      else if (c === ")") parenDepth = Math.max(0, parenDepth - 1);
      else if (/\s/.test(c ?? "") && bracketDepth === 0 && parenDepth === 0) break;
      i++;
    }
    items.push(inner.slice(start, i));
  }
  return items;
}

interface SnapshotEntry {
  seq: number;
  uid: number;
  item: MailItem;
  raw: string;
  size: number;
}

/** Handle one guest IMAP4rev1 TCP connection. */
export function handleImapConnection(conn: ProxyConn, facade: MailProxyFacade): Promise<void> {
  return new Promise<void>((resolve) => {
    const surface = connSurface(conn.socket);
    let closed = false;
    const finish = () => {
      if (closed) return;
      closed = true;
      resolve();
    };
    surface.onClose(finish);

    const writeBytes = (bytes: Uint8Array) => {
      if (closed) return;
      surface.write(bytes);
    };
    const sendLine = (line: string) => {
      writeBytes(enc.encode(`${line}\r\n`));
    };

    // IMAP exposes only THIS desktop's own mailbox. Reject foreign yore6 dests.
    if (conn.destAddr && isYore6Address(conn.destAddr)) {
      const own = facade.ownIdentity();
      if (!own || !matches(IDENTITY_YORE, own.pubkey, conn.destAddr)) {
        sendLine("* BYE Remote mailbox access not permitted");
        surface.close();
        return;
      }
      conn.peerKey = own.pubkey;
    }

    let authed = false;
    let selectedFolder: MailFolder | null = null;
    let readOnly = false;
    let snapshot: SnapshotEntry[] = [];
    const uidMap = new Map<string, number>();
    let nextUid = 1;

    function uidFor(id: string): number {
      let uid = uidMap.get(id);
      if (uid === undefined) {
        uid = nextUid++;
        uidMap.set(id, uid);
      }
      return uid;
    }

    async function loadSnapshot(folder: MailFolder): Promise<SnapshotEntry[]> {
      const items = await facade.list(folder);
      // Oldest first for standard IMAP sequence numbering (1..N).
      const ordered = [...items].sort(
        (a, b) => (a.envelope.sentAt || 0) - (b.envelope.sentAt || 0),
      );
      return ordered.map((item, idx) => {
        const raw = formatRfc5322(item);
        return {
          seq: idx + 1,
          uid: uidFor(item.id),
          item,
          raw,
          size: enc.encode(raw).byteLength,
        };
      });
    }

    // Pending literal state (for AUTHENTICATE PLAIN continuation or APPEND {N}).
    let pendingAuthTag: string | null = null;
    let pendingAppend: {
      tag: string;
      folder: MailFolder;
      remaining: number;
      chunks: Uint8Array[];
    } | null = null;
    let rawBuf: Uint8Array = new Uint8Array(0);
    let processing = false;

    sendLine("* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN] YorePost IMAP4rev1 ready");

    function appendToBuf(chunk: Uint8Array): void {
      if (rawBuf.length === 0) {
        rawBuf = chunk;
        return;
      }
      const next = new Uint8Array(rawBuf.length + chunk.length);
      next.set(rawBuf, 0);
      next.set(chunk, rawBuf.length);
      rawBuf = next;
    }

    function takeLine(): string | null {
      const nl = rawBuf.indexOf(0x0a);
      if (nl < 0) return null;
      const slice = rawBuf.subarray(0, nl);
      rawBuf = rawBuf.subarray(nl + 1);
      const str = dec.decode(slice);
      return str.endsWith("\r") ? str.slice(0, -1) : str;
    }

    async function handleFetch(
      tag: string,
      seqSpec: string,
      itemSpec: string,
      byUid: boolean,
    ): Promise<void> {
      if (!selectedFolder) {
        sendLine(`${tag} BAD No mailbox selected`);
        return;
      }
      const maxVal = byUid ? (snapshot.at(-1)?.uid ?? 0) : snapshot.length;
      const wanted = parseSequenceSet(seqSpec, maxVal);
      const items = parseFetchItems(itemSpec);
      if (byUid && !items.some((it) => it.toUpperCase() === "UID")) {
        items.push("UID");
      }

      for (const entry of snapshot) {
        const key = byUid ? entry.uid : entry.seq;
        if (!wanted.has(key)) continue;

        const parts: string[] = [];
        let markSeen = false;

        for (const rawItem of items) {
          const upper = rawItem.toUpperCase();
          if (upper === "UID") {
            parts.push(`UID ${String(entry.uid)}`);
          } else if (upper === "FLAGS") {
            const flags = entry.item.envelope.readAt ? "\\Seen" : "";
            parts.push(`FLAGS (${flags})`);
          } else if (upper === "RFC822.SIZE") {
            parts.push(`RFC822.SIZE ${String(entry.size)}`);
          } else if (upper === "INTERNALDATE") {
            parts.push(`INTERNALDATE "${formatImapDate(entry.item.envelope.sentAt)}"`);
          } else if (upper === "ENVELOPE") {
            parts.push(`ENVELOPE ${formatImapEnvelope(entry.item)}`);
          } else if (upper === "RFC822" || upper === "BODY[]" || upper === "BODY.PEEK[]") {
            if (upper !== "BODY.PEEK[]") markSeen = true;
            const label = upper === "RFC822" ? "RFC822" : "BODY[]";
            const bytesLen = enc.encode(entry.raw).byteLength;
            parts.push(`${label} {${String(bytesLen)}}\r\n${entry.raw}`);
          } else if (
            upper === "RFC822.HEADER" ||
            upper === "BODY[HEADER]" ||
            upper === "BODY.PEEK[HEADER]"
          ) {
            const { headerBlock } = splitRfc5322(entry.raw);
            const label = upper === "RFC822.HEADER" ? "RFC822.HEADER" : "BODY[HEADER]";
            const bytesLen = enc.encode(headerBlock).byteLength;
            parts.push(`${label} {${String(bytesLen)}}\r\n${headerBlock}`);
          } else if (
            upper === "RFC822.TEXT" ||
            upper === "BODY[TEXT]" ||
            upper === "BODY.PEEK[TEXT]"
          ) {
            if (upper !== "BODY.PEEK[TEXT]") markSeen = true;
            const { body } = splitRfc5322(entry.raw);
            const label = upper === "RFC822.TEXT" ? "RFC822.TEXT" : "BODY[TEXT]";
            const bytesLen = enc.encode(body).byteLength;
            parts.push(`${label} {${String(bytesLen)}}\r\n${body}`);
          } else {
            const hfMatch = /^BODY(?:\.PEEK)?\[HEADER\.FIELDS\s+\(([^)]*)\)\]$/i.exec(rawItem);
            if (hfMatch?.[1]) {
              const fields = hfMatch[1].trim().split(/\s+/).filter(Boolean);
              const filtered = extractHeaderFields(entry.raw, fields);
              const bytesLen = enc.encode(filtered).byteLength;
              parts.push(
                `BODY[HEADER.FIELDS (${fields.join(" ")})] {${String(bytesLen)}}\r\n${filtered}`,
              );
            }
          }
        }

        if (markSeen && !readOnly && !entry.item.envelope.readAt) {
          await facade.markRead(entry.item.id).catch(() => {});
          entry.item = {
            ...entry.item,
            envelope: { ...entry.item.envelope, readAt: Date.now() },
          };
        }

        sendLine(`* ${String(entry.seq)} FETCH (${parts.join(" ")})`);
      }

      sendLine(`${tag} OK ${byUid ? "UID FETCH" : "FETCH"} completed`);
    }

    function handleSearch(tag: string, args: string[], byUid: boolean): void {
      if (!selectedFolder) {
        sendLine(`${tag} BAD No mailbox selected`);
        return;
      }
      const matchesList: number[] = [];
      for (const entry of snapshot) {
        let keep = true;
        for (let i = 0; i < args.length; i++) {
          const term = (args[i] ?? "").toUpperCase();
          if (term === "ALL") continue;
          if (term === "SEEN") {
            if (!entry.item.envelope.readAt) keep = false;
          } else if (term === "UNSEEN") {
            if (entry.item.envelope.readAt) keep = false;
          } else if (term === "SUBJECT" && i + 1 < args.length) {
            const needle = (args[++i] ?? "").toLowerCase();
            if (!entry.item.envelope.subject.toLowerCase().includes(needle)) keep = false;
          } else if (term === "FROM" && i + 1 < args.length) {
            const needle = (args[++i] ?? "").toLowerCase();
            const hay = `${entry.item.envelope.fromName} ${entry.item.envelope.from}`.toLowerCase();
            if (!hay.includes(needle)) keep = false;
          }
        }
        if (keep) matchesList.push(byUid ? entry.uid : entry.seq);
      }
      sendLine(matchesList.length ? `* SEARCH ${matchesList.join(" ")}` : "* SEARCH");
      sendLine(`${tag} OK ${byUid ? "UID SEARCH" : "SEARCH"} completed`);
    }

    async function handleStore(
      tag: string,
      seqSpec: string,
      mode: string,
      flagsSpec: string,
      byUid: boolean,
    ): Promise<void> {
      if (!selectedFolder) {
        sendLine(`${tag} BAD No mailbox selected`);
        return;
      }
      if (readOnly) {
        sendLine(`${tag} NO Mailbox is read-only`);
        return;
      }
      const maxVal = byUid ? (snapshot.at(-1)?.uid ?? 0) : snapshot.length;
      const wanted = parseSequenceSet(seqSpec, maxVal);
      const upperMode = mode.toUpperCase();
      const silent = upperMode.endsWith(".SILENT");
      const wantsSeen = /\\seen/i.test(flagsSpec) && !upperMode.startsWith("-");

      for (const entry of snapshot) {
        const key = byUid ? entry.uid : entry.seq;
        if (!wanted.has(key)) continue;
        if (wantsSeen && !entry.item.envelope.readAt) {
          await facade.markRead(entry.item.id).catch(() => {});
          entry.item = {
            ...entry.item,
            envelope: { ...entry.item.envelope, readAt: Date.now() },
          };
        }
        if (!silent) {
          const flags = entry.item.envelope.readAt ? "\\Seen" : "";
          sendLine(`* ${String(entry.seq)} FETCH (FLAGS (${flags}))`);
        }
      }
      sendLine(`${tag} OK ${byUid ? "UID STORE" : "STORE"} completed`);
    }

    async function handleCommandLine(line: string): Promise<void> {
      if (pendingAuthTag) {
        const tag = pendingAuthTag;
        pendingAuthTag = null;
        if (line === "*") {
          sendLine(`${tag} BAD Authentication cancelled`);
          return;
        }
        authed = true;
        sendLine(`${tag} OK AUTHENTICATE completed`);
        return;
      }

      const tokens = splitImapTokens(line);
      if (tokens.length < 2) {
        sendLine("* BAD Malformed command");
        return;
      }
      const tag = tokens[0] ?? "*";
      const cmd = (tokens[1] ?? "").toUpperCase();

      if (cmd === "CAPABILITY") {
        sendLine("* CAPABILITY IMAP4rev1 AUTH=PLAIN");
        sendLine(`${tag} OK CAPABILITY completed`);
        return;
      }
      if (cmd === "NOOP") {
        if (selectedFolder) {
          snapshot = await loadSnapshot(selectedFolder);
        }
        sendLine(`${tag} OK NOOP completed`);
        return;
      }
      if (cmd === "LOGOUT") {
        sendLine("* BYE YorePost IMAP4rev1 Server logging out");
        sendLine(`${tag} OK LOGOUT completed`);
        surface.close();
        return;
      }
      if (cmd === "LOGIN") {
        authed = true;
        sendLine(`${tag} OK LOGIN completed`);
        return;
      }
      if (cmd === "AUTHENTICATE") {
        const mech = (tokens[2] ?? "").toUpperCase();
        if (mech !== "PLAIN") {
          sendLine(`${tag} NO Unsupported mechanism`);
          return;
        }
        if (tokens.length >= 4) {
          authed = true;
          sendLine(`${tag} OK AUTHENTICATE completed`);
        } else {
          pendingAuthTag = tag;
          sendLine("+ ");
        }
        return;
      }

      if (!authed) {
        sendLine(`${tag} NO Please authenticate first`);
        return;
      }

      if (cmd === "LIST" || cmd === "LSUB") {
        const pattern = tokens[3] ?? "*";
        if (pattern === "") {
          sendLine(`* ${cmd} (\\Noselect) "/" ""`);
        } else {
          for (const mb of IMAP_MAILBOXES) {
            if (matchImapWildcard(mb.imapName, pattern)) {
              sendLine(`* ${cmd} (\\HasNoChildren) "/" "${mb.imapName}"`);
            }
          }
        }
        sendLine(`${tag} OK ${cmd} completed`);
        return;
      }

      if (cmd === "SELECT" || cmd === "EXAMINE") {
        const mb = resolveMailbox(tokens[2] ?? "");
        if (!mb) {
          sendLine(`${tag} NO Mailbox does not exist`);
          return;
        }
        selectedFolder = mb.folder;
        readOnly = cmd === "EXAMINE";
        snapshot = await loadSnapshot(mb.folder);
        sendLine(`* ${String(snapshot.length)} EXISTS`);
        sendLine("* 0 RECENT");
        sendLine("* FLAGS (\\Seen)");
        sendLine("* OK [UIDVALIDITY 1] UIDs valid");
        sendLine(`* OK [UIDNEXT ${String(nextUid)}] Predicted next UID`);
        sendLine(`${tag} OK [${readOnly ? "READ-ONLY" : "READ-WRITE"}] ${cmd} completed`);
        return;
      }

      if (cmd === "STATUS") {
        const mb = resolveMailbox(tokens[2] ?? "");
        if (!mb) {
          sendLine(`${tag} NO Mailbox does not exist`);
          return;
        }
        const items = await loadSnapshot(mb.folder);
        const unseen = items.filter((e) => !e.item.envelope.readAt).length;
        const requested = (tokens[3] ?? "(MESSAGES UNSEEN)")
          .replace(/^[()]|[()]$/g, "")
          .toUpperCase()
          .split(/\s+/)
          .filter(Boolean);
        const vals: string[] = [];
        for (const r of requested) {
          if (r === "MESSAGES") vals.push(`MESSAGES ${String(items.length)}`);
          else if (r === "RECENT") vals.push("RECENT 0");
          else if (r === "UNSEEN") vals.push(`UNSEEN ${String(unseen)}`);
          else if (r === "UIDVALIDITY") vals.push("UIDVALIDITY 1");
          else if (r === "UIDNEXT") vals.push(`UIDNEXT ${String(nextUid)}`);
        }
        sendLine(`* STATUS "${mb.imapName}" (${vals.join(" ")})`);
        sendLine(`${tag} OK STATUS completed`);
        return;
      }

      if (cmd === "CHECK" || cmd === "EXPUNGE") {
        if (!selectedFolder) {
          sendLine(`${tag} BAD No mailbox selected`);
          return;
        }
        sendLine(`${tag} OK ${cmd} completed`);
        return;
      }

      if (cmd === "CLOSE") {
        selectedFolder = null;
        snapshot = [];
        sendLine(`${tag} OK CLOSE completed`);
        return;
      }

      if (cmd === "SEARCH") {
        handleSearch(tag, tokens.slice(2), false);
        return;
      }

      if (cmd === "FETCH") {
        const seqSpec = tokens[2] ?? "";
        const itemSpec = tokens.slice(3).join(" ");
        await handleFetch(tag, seqSpec, itemSpec, false);
        return;
      }

      if (cmd === "STORE") {
        const seqSpec = tokens[2] ?? "";
        const mode = tokens[3] ?? "";
        const flagsSpec = tokens.slice(4).join(" ");
        await handleStore(tag, seqSpec, mode, flagsSpec, false);
        return;
      }

      if (cmd === "UID") {
        const sub = (tokens[2] ?? "").toUpperCase();
        if (sub === "FETCH") {
          await handleFetch(tag, tokens[3] ?? "", tokens.slice(4).join(" "), true);
          return;
        }
        if (sub === "SEARCH") {
          handleSearch(tag, tokens.slice(3), true);
          return;
        }
        if (sub === "STORE") {
          await handleStore(tag, tokens[3] ?? "", tokens[4] ?? "", tokens.slice(5).join(" "), true);
          return;
        }
        sendLine(`${tag} BAD Unsupported UID subcommand`);
        return;
      }

      if (cmd === "APPEND") {
        const mb = resolveMailbox(tokens[2] ?? "");
        if (!mb || mb.folder !== "Drafts") {
          sendLine(`${tag} NO APPEND is only supported on Drafts`);
          return;
        }
        const litToken = tokens.at(-1) ?? "";
        const litMatch = /^\{(\d+)\+?\}$/.exec(litToken);
        if (!litMatch?.[1]) {
          sendLine(`${tag} BAD APPEND requires a literal size`);
          return;
        }
        const size = Number.parseInt(litMatch[1], 10);
        if (!Number.isFinite(size) || size < 0 || size > 1024 * 1024) {
          sendLine(`${tag} NO Literal size out of range`);
          return;
        }
        pendingAppend = { tag, folder: mb.folder, remaining: size, chunks: [] };
        if (!litToken.endsWith("+}")) {
          sendLine("+ Ready for literal data");
        }
        return;
      }

      sendLine(`${tag} BAD Command unrecognized`);
    }

    async function processBuffer(): Promise<void> {
      if (processing) return;
      processing = true;
      try {
        while (!closed) {
          if (pendingAppend) {
            if (rawBuf.length === 0) break;
            const take = Math.min(pendingAppend.remaining, rawBuf.length);
            pendingAppend.chunks.push(rawBuf.slice(0, take));
            rawBuf = rawBuf.subarray(take);
            pendingAppend.remaining -= take;
            if (pendingAppend.remaining > 0) break;
            // Consume the trailing CRLF after the literal once it arrives.
            const trailing = takeLine();
            if (trailing === null) break;
            const finished = pendingAppend;
            pendingAppend = null;
            const total = finished.chunks.reduce((sum, c) => sum + c.byteLength, 0);
            const merged = new Uint8Array(total);
            let offset = 0;
            for (const c of finished.chunks) {
              merged.set(c, offset);
              offset += c.byteLength;
            }
            const parsed = parseRfc5322(dec.decode(merged));
            const toAddr = parsed.to ? parseMailAddress(parsed.to) : null;
            await facade.saveDraft({
              to: toAddr?.pubkey ?? "",
              toName: toAddr?.displayName ?? "",
              subject: parsed.subject,
              body: parsed.body,
            });
            sendLine(`${finished.tag} OK APPEND completed`);
            continue;
          }

          const line = takeLine();
          if (line === null) break;
          await handleCommandLine(line);
        }
      } finally {
        processing = false;
      }
    }

    surface.onData((chunk) => {
      appendToBuf(chunk);
      void processBuffer().catch(() => {
        surface.close();
      });
    });
  });
}
