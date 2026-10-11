// Signed, inspectable records shared by Yore apps. A proof is a flattened
// JWS JSON serialization. The signature covers the original encoded header
// and payload; verifiers must never recreate those bytes from parsed JSON.
import { sign, verify } from "./identity.ts";

/** The signed proof profile's algorithm identifier. */
export const PROOF_ALGORITHM = "https://yore.computer/alg/bip340-secp256k1-v1";

/** A flattened JWS carrying one signed payload. */
export interface SignedProof {
  /** Encoded integrity-protected algorithm and key identifier. */
  protected: string;
  /** Encoded original payload bytes. */
  payload: string;
  /** Encoded BIP-340 signature. */
  signature: string;
}

/** The outcome of checking a signed proof. */
export interface ProofResult {
  /** Whether the signature and profile are valid. */
  valid: boolean;
  /** The key that signed the proof, when available. */
  signer: string;
  /** The exact decoded payload text. */
  payloadText: string;
  /** Parsed payload for app-specific checks. */
  payload: Record<string, unknown> | null;
  /** Why a proof failed. */
  reason?: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const KEY = /^[a-f0-9]{64}$/;
const B64 = /^[A-Za-z0-9_-]*$/;

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unbase64url(value: string): Uint8Array {
  if (!B64.test(value) || value.length % 4 === 1) throw new Error("Invalid base64url");
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  if (base64url(bytes) !== value) throw new Error("Non-canonical base64url");
  return bytes;
}

function parseObject(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object" || Array.isArray(value) || JSON.stringify(value) !== text)
    throw new Error("Invalid proof JSON");
  return value as Record<string, unknown>;
}

/** Sign a versioned record as a flattened JWS. */
export async function createProof(
  payload: Record<string, unknown> & { signer: string },
  signer: (bytes: Uint8Array) => Promise<string> = (bytes) => sign(bytes),
): Promise<SignedProof> {
  if (!KEY.test(payload.signer)) throw new Error("Invalid signer key");
  const protectedPart = base64url(
    encoder.encode(JSON.stringify({ alg: PROOF_ALGORITHM, kid: payload.signer })),
  );
  const payloadPart = base64url(encoder.encode(JSON.stringify(payload)));
  const signature = await signer(encoder.encode(`${protectedPart}.${payloadPart}`));
  if (!/^[a-f0-9]{128}$/.test(signature)) throw new Error("Invalid proof signature");
  return {
    protected: protectedPart,
    payload: payloadPart,
    signature: base64url(hexBytes(signature)),
  };
}

function hexBytes(hex: string): Uint8Array {
  return Uint8Array.from({ length: hex.length / 2 }, (_, i) =>
    parseInt(hex.slice(i * 2, i * 2 + 2), 16),
  );
}

function bytesHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Verify the original JWS encoding and return its signed content. */
export async function verifyProof(input: unknown): Promise<ProofResult> {
  const invalid = (
    reason: string,
    signer = "",
    payloadText = "",
    payload: Record<string, unknown> | null = null,
  ): ProofResult => ({
    valid: false,
    signer,
    payloadText,
    payload,
    reason,
  });
  try {
    const proof = typeof input === "string" ? parseObject(input) : input;
    if (!proof || typeof proof !== "object" || Array.isArray(proof))
      return invalid("Invalid proof");
    const p = proof as Record<string, unknown>;
    if (
      Object.keys(p).sort().join(",") !== "payload,protected,signature" ||
      typeof p.protected !== "string" ||
      typeof p.payload !== "string" ||
      typeof p.signature !== "string"
    )
      return invalid("Invalid JWS fields");
    const payloadText = decoder.decode(unbase64url(p.payload));
    const payload = parseObject(payloadText);
    const header = parseObject(decoder.decode(unbase64url(p.protected)));
    if (
      Object.keys(header).sort().join(",") !== "alg,kid" ||
      header.alg !== PROOF_ALGORITHM ||
      typeof header.kid !== "string" ||
      !KEY.test(header.kid)
    )
      return invalid(
        "Unsupported proof header",
        typeof header.kid === "string" ? header.kid : "",
        payloadText,
        payload,
      );
    if (payload.signer !== header.kid || typeof payload.type !== "string" || payload.v !== 1)
      return invalid("Proof context mismatch", header.kid, payloadText, payload);
    const signature = unbase64url(p.signature);
    if (signature.length !== 64)
      return invalid("Invalid signature length", header.kid, payloadText, payload);
    const valid = await verify(
      header.kid,
      encoder.encode(`${p.protected}.${p.payload}`),
      bytesHex(signature),
    );
    return {
      valid,
      signer: header.kid,
      payloadText,
      payload,
      ...(!valid && { reason: "Signature does not match" }),
    };
  } catch {
    return invalid("Malformed proof");
  }
}
