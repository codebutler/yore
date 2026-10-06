// NIP-17 direct messages over ensureNostr().messenger (hoisted from Chirp so
// every program sends DMs through the service). Under ?mocknostr=1 they are
// kept in memory and a kind-14 note is injected for notification demos.
// Every DM this session sent (and, under the mock, received) is listed by
// sessionDms; the real messenger's inbound stream is not wired yet.

import { ensureNostr } from "./ensure.ts";
import { isMockNostrEnabled, mockInject } from "./mock.ts";
import { currentIdentity, publicIdentity } from "../../identity.ts";
import { sign } from "../../identity.ts";
import { bytesToHex, hexToBytes } from "../../../std/hex.ts";

export interface DmMessage {
  id: string;
  from: string;
  to: string;
  text: string;
  ts: number;
}

/** This session's DMs (sent, and received under the mock). */
const mockDms: DmMessage[] = [];
const dmListeners = new Set<(m: DmMessage) => void>();

export function mockDmReset(): void {
  mockDms.length = 0;
  dmListeners.clear();
}

export async function sendDm(toPubkey: string, text: string): Promise<DmMessage> {
  const me = await publicIdentity();
  const h = await ensureNostr();

  if (isMockNostrEnabled() || !h.messenger) {
    const msg: DmMessage = {
      id: bytesToHex(crypto.getRandomValues(new Uint8Array(16))),
      from: me.pubkey,
      to: toPubkey,
      text,
      ts: Date.now(),
    };
    mockDms.push(msg);
    for (const fn of dmListeners) {
      try {
        fn(msg);
      } catch {
        /* */
      }
    }
    // Also inject a kind-14 shaped note for notification badge demos.
    const created_at = Math.floor(Date.now() / 1000);
    const base = {
      pubkey: me.pubkey,
      created_at,
      kind: 14,
      tags: [["p", toPubkey]],
      content: text,
    };
    const idPayload = JSON.stringify([
      0,
      base.pubkey,
      base.created_at,
      base.kind,
      base.tags,
      base.content,
    ]);
    const idBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(idPayload));
    const id = bytesToHex(new Uint8Array(idBytes));
    const sig = await sign(hexToBytes(id));
    mockInject({ ...base, id, sig });
    return msg;
  }

  // Real NIP-17 via NDK messenger when available.
  const messenger = h.messenger as {
    sendMessage?: (to: string, content: string) => Promise<{ id?: string }>;
  };
  if (typeof messenger.sendMessage === "function") {
    const sent = await messenger.sendMessage(toPubkey, text);
    const msg: DmMessage = {
      id: sent?.id || bytesToHex(crypto.getRandomValues(new Uint8Array(16))),
      from: me.pubkey,
      to: toPubkey,
      text,
      ts: Date.now(),
    };
    mockDms.push(msg);
    for (const fn of dmListeners) {
      try {
        fn(msg);
      } catch {
        /* */
      }
    }
    return msg;
  }
  throw new Error("DM messenger unavailable");
}

export function sessionDms(withPubkey?: string): DmMessage[] {
  const me = currentIdentity();
  if (!me) return [];
  return mockDms.filter(
    (m) =>
      !withPubkey ||
      (m.from === withPubkey && m.to === me.pubkey) ||
      (m.to === withPubkey && m.from === me.pubkey) ||
      (m.from === me.pubkey && m.to === withPubkey),
  );
}

export function onDm(fn: (m: DmMessage) => void): () => void {
  dmListeners.add(fn);
  return () => dmListeners.delete(fn);
}
