/** Host-key and invite parsing shared by native and Wrench clients. */
import { decodeNpubOrHex } from "../system/nostr.ts";

/** A normalized, pinned host key with an optional short-lived invite token. */
export interface RemoteDesktopAddress {
  /** The normalized 64-digit public key of the host. */
  readonly key: string;
  /** The optional one-use token carried by an invite link. */
  readonly invite?: string;
}

export function parseRemoteDesktopAddress(value: string): RemoteDesktopAddress | null {
  const input = value.trim();
  if (!input) return null;
  if (/^remote-desktop:join\?/i.test(input)) {
    try {
      const url = new URL(input);
      const key = decodeNpubOrHex(url.searchParams.get("key") ?? "");
      const invite = url.searchParams.get("invite");
      if (!key || (invite && !/^[0-9a-f]{32}$/.test(invite))) return null;
      return { key, ...(invite ? { invite } : {}) };
    } catch {
      return null;
    }
  }
  const key = decodeNpubOrHex(input);
  return key ? { key } : null;
}
