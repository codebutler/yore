// Identity: who this desktop's user is. The x-only public key (64-hex) is
// the stable user identity; the private half and everything that uses it
// live in identity/internal/keys.ts, out of reach of programs and Wren.
// Programs sign as the user through `sign`, which never hands out the key
// and asks the user before a program the user runs (a script, a droplet, a
// Wrench project or made app) signs for the first time.

/**
 * Who this desktop's user is: the public key that signs what they send, their screen name and profile.
 *
 * The same identity signs Buzz, Mail and collaboration messages. Scripts
 * read its public half; the private key never leaves the desktop.
 *
 * @example
 * ```wren
 * import "system/identity" for Identity
 * var me = Identity.me()
 * System.print(me.pubkey.count) //> 64
 * ```
 *
 * @wren-service
 */

import { bytesToHex, hexToBytes } from "../std/hex.ts";
import {
  current,
  loadOrCreate,
  saveIdentityFields,
  signBytes,
  verifyBytes,
} from "./identity/internal/keys.ts";
import { programSpec, type Program } from "./program/internal/program.ts";
import {
  createSigningPermissionGate,
  PermissionError,
  signingKey,
} from "./scripting/internal/permissions.ts";

/** The public half of the identity: what a script may read.
 *  @wren-name IdentityCard */
export interface PublicIdentity {
  /** The public key, 64 hex digits: the stable id others know this user by. */
  readonly pubkey: string;
  /** The screen name, or null before the user has chosen one. */
  readonly screenName: string | null;
  /** The profile text ("" when empty). */
  readonly profile: string;
}

function card(id: { nostrPubkey: string; screenName: string | null; profile: string }) {
  return { pubkey: id.nostrPubkey, screenName: id.screenName, profile: id.profile };
}

/**
 * This user's public key, screen name and profile.
 *
 * @example
 * ```wren
 * import "system/identity" for Identity
 * System.print(Identity.me().profile is String) //> true
 * ```
 *
 * @wren-name me
 */
export async function publicIdentity(): Promise<PublicIdentity> {
  return card(await loadOrCreate());
}

/**
 * This user's public key, screen name and profile if the desktop has loaded them, or null.
 *
 * The desktop loads the identity as it starts, so this is null only very
 * early. `me()` waits for it instead.
 *
 * @example
 * ```wren
 * import "system/identity" for Identity
 * var card = Identity.current()
 * System.print(card == null || card.pubkey.count == 64) //> true
 * ```
 *
 * @wren-name current
 */
export function currentIdentity(): PublicIdentity | null {
  const id = current();
  return id ? card(id) : null;
}

/**
 * Changes the user's screen name: what Buzz, Mail and the log-on panel show.
 */
export async function setScreenName(name: string): Promise<void> {
  await saveIdentityFields({ screenName: name });
}

/** Changes the user's profile text (Buzz's Get Info shows it). */
export async function setProfile(text: string): Promise<void> {
  await saveIdentityFields({ profile: text });
}

/** Who asks to sign: the caller supplies it (a script never passes one). */
export interface SignOptions {
  /** The program asking. A Wren program's call supplies its own; the
   *  desktop's own code passes none and is not asked about. */
  program?: Program;
}

/** One gate per program, so "Once" lasts the program's run. */
const signingGates = new WeakMap<Program, ReturnType<typeof createSigningPermissionGate>>();

/**
 * Signs `message` as the user: the BIP-340 Schnorr signature by the user's key, as 128 hex digits.
 *
 * Anyone with the user's public key can check it with `verify`. The key
 * itself never leaves the desktop. The first time a program signs, the user
 * is asked whether it may (Always, Once or Never; Security settings keeps
 * the answer, by the program's name and folder). A refusal is a
 * `PERMISSION_DENIED` error, and so is a program with no name at all.
 *
 * @example
 * ```wren
 * import "system/identity" for Identity
 * var me = Identity.me()
 * var sig = Identity.sign("hello")
 * System.print(sig.count) //> 128
 * System.print(Identity.verify(me.pubkey, "hello", sig)) //> true
 * ```
 */
export async function sign(message: Uint8Array, options: SignOptions = {}): Promise<string> {
  const id = await loadOrCreate();
  const program = options.program;
  if (program) {
    let gate = signingGates.get(program);
    if (!gate) signingGates.set(program, (gate = createSigningPermissionGate()));
    const spec = programSpec(program);
    // A grant is remembered by the program's name: one with none would
    // share it with every other nameless program, so it is refused.
    if (!spec.title && !spec.path)
      throw new PermissionError("a program with no name cannot be allowed to sign as you");
    await gate.check(signingKey(spec), "sign", spec.title || spec.path);
  }
  return bytesToHex(await signBytes(id.nostrPrivKey, message));
}

/**
 * Whether `signature` (hex, as `sign` makes it) is `pubkey`'s signature of `message`.
 *
 * A malformed key or signature is simply not a match.
 *
 * @example
 * ```wren
 * import "system/identity" for Identity
 * System.print(Identity.verify("00" * 32, "hello", "00" * 64)) //> false
 * ```
 */
export async function verify(
  pubkey: string,
  message: Uint8Array,
  signature: string,
): Promise<boolean> {
  try {
    return await verifyBytes(pubkey, message, hexToBytes(signature));
  } catch {
    return false;
  }
}
