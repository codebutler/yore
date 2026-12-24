// Whose a profile archive is. Its footer signs the hash over every line before it,
// so over every file, setting and row in it: the encrypted keys alone say only
// whose keys are in there, not that the rest is as it was exported.

import type { ProfileBundleSignature } from "../../../platform/profile-bundle.ts";
import { bytesToHex } from "../../../std/hex.ts";
import type { IdentityRecord } from "../../identity/internal/identity-storage.ts";
import { signBytes } from "../../identity/internal/keys.ts";
import { systemTranscript, verifySystem } from "../../identity/internal/system-signature.ts";

const TAG = "yore-profile-bundle-v1";

interface SignedBundle {
  readonly bundleId: string;
  /** The hash over all its lines but the last. */
  readonly sha256: string;
}

/** Signs with the identity that is in the archive. */
export async function signProfileBundle(
  identity: Pick<IdentityRecord, "nostrPrivKey" | "nostrPubkey">,
  { bundleId, sha256 }: SignedBundle,
): Promise<ProfileBundleSignature> {
  const transcript = systemTranscript(TAG, [bundleId, sha256]);
  return {
    pubkey: identity.nostrPubkey,
    sig: bytesToHex(await signBytes(identity.nostrPrivKey, transcript)),
  };
}

/** The key that signed an archive read to its end; null where none did, as in one
 *  from an older Yore: nothing proves whose that is. Throws where the signature is
 *  of something else, since somebody changed the archive then. Whether the key is
 *  the user's is for the caller to compare. */
export async function profileBundleSigner({
  bundleId,
  sha256,
  signature,
}: SignedBundle & { readonly signature: ProfileBundleSignature | null }): Promise<string | null> {
  if (!signature) return null;
  const { pubkey, sig } = signature;
  if (!(await verifySystem(pubkey, TAG, [bundleId, sha256], sig)))
    throw new Error(
      "The signature of this profile archive is wrong: it was changed after its export.",
    );
  return pubkey;
}
