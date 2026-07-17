// Invite crypto + internal-URL minting/parsing. Leaf module: WebCrypto +
// URL/btoa/atob globals only — no DOM, no transport, no identity/storage
// import, so it loads headless under `bun test`.
//
//   const secret = randomSecret();                       // host
//   const roomId = await roomIdForSecret(secret);
//   const url = buildJoinUrl({ scheme:'paint', secret, hostPubkey });
//   …peer side…
//   const p = parseJoinParams(new URL(url));             // { secret, hostPubkey }
//
// The secret is the capability (also the Trystero room password); the
// host pubkey anchors host verification (signRoomNonce / verifyRoomNonce).

const enc = new TextEncoder();

function b64url(bytes: Uint8Array<ArrayBuffer>) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function hexToBytes(hex: string) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function randomSecret() {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

export function randomNonce() {
  return b64url(crypto.getRandomValues(new Uint8Array(16)));
}

// Public, one-way room id. Relays see only this hash; the secret stays in the link.
export async function roomIdForSecret(secret: string) {
  const hash = await crypto.subtle.digest("SHA-256", enc.encode("cb-room|" + secret));
  return b64url(new Uint8Array(hash));
}

// `scheme` is the app's registry id (e.g. 'text', 'paint').
export function buildJoinUrl({
  scheme,
  secret,
  hostPubkey,
}: {
  scheme: string;
  secret: string;
  hostPubkey: string;
}) {
  const qs = new URLSearchParams({ s: secret, k: hostPubkey }).toString();
  return `${scheme}:join?${qs}`;
}

// `url` is the URL object url-schemes hands to openUrl(url, parsed).
export function parseJoinParams(url: URL) {
  if (!url || url.pathname !== "join") return null;
  const secret = url.searchParams.get("s");
  const hostPubkey = url.searchParams.get("k");
  if (!secret || !hostPubkey) return null;
  return { secret, hostPubkey };
}

// Host side: sign roomId||nonce with our Ed25519 private key (a CryptoKey).
export async function signRoomNonce(signingPrivateKey: CryptoKey, roomId: string, nonce: string) {
  const sig = await crypto.subtle.sign(
    "Ed25519",
    signingPrivateKey,
    enc.encode(roomId + "|" + nonce),
  );
  return new Uint8Array(sig);
}

// Peer side: verify a host's signature against the pubkey (hex) from the link.
export async function verifyRoomNonce(
  hostPubkeyHex: string,
  roomId: string,
  nonce: string,
  sig: BufferSource,
) {
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      hexToBytes(hostPubkeyHex),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify("Ed25519", key, sig, enc.encode(roomId + "|" + nonce));
  } catch (e) {
    console.warn("[invite] verifyRoomNonce failed:", e);
    return false;
  }
}
