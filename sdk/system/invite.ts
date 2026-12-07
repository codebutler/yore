/**
 * Invite secret, room-id derivation and `<scheme>:join` URL minting/parsing.
 * Shared by YoreLink sessions (`sdk/net/yorelink/invite.ts`) and folder-sync
 * (`sdk/system/sync/invite.ts`). Leaf module: WebCrypto + URL/btoa globals
 * only — no DOM, no transport, no storage, safe under `bun test`.
 *
 * @wren-hidden
 */

const enc = new TextEncoder();

function b64url(bytes: Uint8Array<ArrayBuffer>): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomSecret(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

export function randomNonce(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(16)));
}

// Public, one-way room id. Relays see only this hash; the secret stays in the link.
export async function roomIdForSecret(secret: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", enc.encode("yore-room|" + secret));
  return b64url(new Uint8Array(hash));
}

// `scheme` is the app's registry id (e.g. 'text', 'paint', 'sync').
export function buildJoinUrl({
  scheme,
  secret,
  hostPubkey,
}: {
  scheme: string;
  secret: string;
  hostPubkey: string;
}): string {
  const qs = new URLSearchParams({ s: secret, k: hostPubkey }).toString();
  return `${scheme}:join?${qs}`;
}

// `url` is the URL object url-schemes hands to openUrl(url, parsed).
export function parseJoinParams(
  url: URL | null | undefined,
): { secret: string; hostPubkey: string } | null {
  if (!url || url.pathname !== "join") return null;
  const secret = url.searchParams.get("s");
  const hostPubkey = url.searchParams.get("k");
  if (!secret || !hostPubkey) return null;
  return { secret, hostPubkey };
}

export function validChallengeNonce(nonce: unknown): nonce is string {
  return typeof nonce === "string" && /^[A-Za-z0-9_-]{22}$/.test(nonce);
}
