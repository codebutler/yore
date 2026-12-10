import { SYSTEM_SIGNING_PREFIX } from "./signing-domain.ts";
import { loadOrCreate, signBytes, verifyBytes } from "./keys.ts";
import { identityWorkerTransport } from "./transport.ts";
import { bytesToHex, hexToBytes } from "../../../std/hex.ts";
import { canonicalJson } from "./canonical.ts";

/** Protocol, message and version of a system credential. */
export type SystemSignatureTag = `yore-${string}-v${number}`;
export type SystemSignatureField = string | number | boolean;

const TAG = /^yore-[a-z0-9]+(?:-[a-z0-9]+)*-v[1-9][0-9]*$/;
const PUBKEY = /^[0-9a-f]{64}$/;
const SIG = /^[0-9a-f]{128}$/;

/** Exact bytes signed by a system credential. */
export function systemTranscript(
  tag: SystemSignatureTag,
  fields: readonly SystemSignatureField[],
): Uint8Array {
  if (!TAG.test(tag)) throw new Error("Invalid system signature tag");
  for (const field of fields) {
    if (
      (typeof field !== "string" && typeof field !== "boolean" && typeof field !== "number") ||
      (typeof field === "number" && !Number.isFinite(field))
    )
      throw new Error("Invalid system signature field");
  }
  return new TextEncoder().encode(SYSTEM_SIGNING_PREFIX + canonicalJson([tag, ...fields]));
}

/** Sign with the loaded desktop identity, bound to the key named in the credential. */
export async function signSystem(
  signer: string,
  tag: SystemSignatureTag,
  fields: readonly SystemSignatureField[],
): Promise<string> {
  const remote = identityWorkerTransport();
  if (remote) {
    // Validate inputs locally before crossing the boundary.
    systemTranscript(tag, fields);
    return remote.signSystem(signer, tag, fields);
  }
  const transcript = systemTranscript(tag, fields);
  const identity = await loadOrCreate();
  if (identity.nostrPubkey !== signer) throw new Error("System signature identity changed");
  return bytesToHex(await signBytes(identity.nostrPrivKey, transcript));
}

/** Malformed credentials and failed signatures are both rejected. */
export async function verifySystem(
  pubkey: string,
  tag: SystemSignatureTag,
  fields: readonly SystemSignatureField[],
  sig: string,
): Promise<boolean> {
  if (!PUBKEY.test(pubkey) || !SIG.test(sig)) return false;
  try {
    return await verifyBytes(pubkey, systemTranscript(tag, fields), hexToBytes(sig));
  } catch {
    return false;
  }
}
