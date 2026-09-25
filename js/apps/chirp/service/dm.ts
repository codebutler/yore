// js/apps/chirp/service/dm.ts — NIP-17 DM façade over sdk/system/nostr/internal ensureNostr().messenger.
// Under ?mocknostr=1, stores plaintext-ish mock wraps in memory.

import { ensureNostr } from "../../../../sdk/system/nostr/internal/ensure.ts";
import { isMockNostrEnabled, mockInject } from "../../../../sdk/system/nostr/internal/mock.ts";
import { currentIdentity, publicIdentity } from "../../../../sdk/system/identity.ts";
import { signAsUser } from "../../../../sdk/system/identity/internal/user-signature.ts";
import { bytesToHex, hexToBytes } from "../../../../sdk/std/hex.ts";

export interface DmMessage {
  id: string;
  from: string;
  to: string;
  text: string;
  ts: number;
}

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
    const sig = bytesToHex(await signAsUser(hexToBytes(id)));
    mockInject({ ...base, id, sig });
    return msg;
  }

  // Real NIP-17 via NDK messenger when available.
  const messenger = h.messenger as {
    sendMessage?: (to: string, content: string) => Promise<{ id?: string }>;
  };
  if (typeof messenger.sendMessage === "function") {
    const sent = await messenger.sendMessage(toPubkey, text);
    return {
      id: sent?.id || bytesToHex(crypto.getRandomValues(new Uint8Array(16))),
      from: me.pubkey,
      to: toPubkey,
      text,
      ts: Date.now(),
    };
  }
  throw new Error("DM messenger unavailable");
}

export function listMockDms(withPubkey?: string): DmMessage[] {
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

export async function openDmCompose(_pubkey: string): Promise<void> {
  // App view handles navigation; this is a seam for Cards/Buzz overflow.
}
