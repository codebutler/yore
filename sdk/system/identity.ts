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
import { readLocalStorage } from "../platform/storage.ts";
import {
  current,
  loadOrCreate,
  saveIdentityFields,
  signBytes,
  verifyBytes,
} from "./identity/internal/keys.ts";
import type { Program } from "./program/internal/program.ts";
import { checkProgramMay, PermissionError } from "./scripting/internal/permissions.ts";
import { isSystemSigningMessage } from "./identity/internal/signing-domain.ts";
import { identityWorkerTransport } from "./identity/internal/transport.ts";
import {
  cleanContactCard,
  EMPTY_CONTACT_CARD,
  type ContactCard,
} from "./identity/internal/contact-card.ts";

export type { ContactCard } from "./identity/internal/contact-card.ts";

const programPrefix = new TextEncoder().encode("yore-program:");

function programMessage(message: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(programPrefix.length + message.length);
  bytes.set(programPrefix);
  bytes.set(message, programPrefix.length);
  return bytes;
}

// localStorage["yore.identity.signatureDebug"]="1" traces the signing context
// without logging message bytes, keys or signatures.
function debugSignature(operation: "sign" | "verify", program: boolean): void {
  if (readLocalStorage("yore.identity.signatureDebug") === "1")
    console.debug("[identity-signature]", operation, program ? "program" : "desktop");
}

/** The public half of the identity: what a script may read.
 *  @wren-name IdentityCard */
export interface PublicIdentity {
  /** The public key, 64 hex digits: the stable id others know this user by. */
  readonly pubkey: string;
  /** The screen name, or null before the user has chosen one. */
  readonly screenName: string | null;
  /** The profile text ("" when empty). */
  readonly profile: string;
  /** The user's My Card: what YoreNet tells the people they meet, and what
   *  their address books keep current. Every field is empty until set. */
  readonly card: ContactCard;
}

function card(id: {
  nostrPubkey: string;
  screenName: string | null;
  profile: string;
  card?: ContactCard;
}): PublicIdentity {
  return {
    pubkey: id.nostrPubkey,
    screenName: id.screenName,
    profile: id.profile,
    card: id.card ?? EMPTY_CONTACT_CARD,
  };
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
  const remote = identityWorkerTransport();
  if (remote) return remote.publicIdentity();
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
  const remote = identityWorkerTransport();
  if (remote) return remote.currentIdentity();
  const id = current();
  return id ? card(id) : null;
}

/**
 * Changes the user's screen name: what Buzz, Mail and the log-on panel show.
 */
export async function setScreenName(name: string): Promise<void> {
  const remote = identityWorkerTransport();
  if (remote) return remote.setScreenName(name);
  await saveIdentityFields({ screenName: name });
}

/** Changes the user's profile text (Buzz's Get Info shows it). */
export async function setProfile(text: string): Promise<void> {
  const remote = identityWorkerTransport();
  if (remote) return remote.setProfile(text);
  await saveIdentityFields({ profile: text });
}

/**
 * Changes the user's My Card: the contact card YoreNet tells everyone they meet.
 *
 * Each field is trimmed and cut to its limit. Anyone whose address book
 * holds this user sees the change the next time this user is online (a
 * minute at most). An empty card is not published.
 *
 * @example
 * ```wren
 * import "system/identity" for Identity
 * Identity.setCard({"name": "Ada Lovelace", "phone": "", "email": "ada@example.com",
 *   "address": "", "website": "", "note": "Analytical Engine consultancy"})
 * System.print(Identity.me().card.email) //> ada@example.com
 * ```
 */
export async function setCard(card: ContactCard): Promise<void> {
  const clean = cleanContactCard(card) ?? EMPTY_CONTACT_CARD;
  const remote = identityWorkerTransport();
  if (remote) return remote.setCard(clean);
  await saveIdentityFields({ card: clean });
}

/** The caller context: a script never supplies its own program. */
export interface SignOptions {
  /** The program asking. A Wren program's call supplies its own; the
   *  desktop's own code passes none and is not asked about. */
  program?: Program;
}

/**
 * Signs `message` as the user, returning a 128-digit hex BIP-340 Schnorr signature.
 *
 * A program signs `utf8("yore-program:") + message`; its signature verifies
 * through a program's `verify`, but cannot sign a desktop or Nostr credential.
 * Desktop TypeScript calls with no program sign the original message bytes.
 * For a structured message, sign `Canonical.json(record)` so both sides use the same bytes.
 * Anyone with the user's public key can check the signature with `verify` in
 * the matching context. The key itself never leaves the desktop. The first
 * time a program signs, the user is asked whether it may (Always, Once or
 * Never; Security settings keeps the answer by the program's name and
 * folder; one with no file yet is asked each run). A refusal is a
 * `PERMISSION_DENIED` error, as is a program with no name at all.
 *
 * @example
 * ```wren
 * import "system/identity" for Identity
 * var me = Identity.me()
 * var sig = Identity.sign("hello")
 * System.print(sig.count) //> 128
 * System.print(Identity.verify(me.pubkey, "hello", sig)) //> true
 * System.print(Identity.verify(me.pubkey, "other", sig)) //> false
 * ```
 */
export async function sign(message: Uint8Array, options: SignOptions = {}): Promise<string> {
  const remote = identityWorkerTransport();
  if (remote && !options.program) {
    debugSignature("sign", false);
    return remote.sign(message);
  }
  if (options.program && isSystemSigningMessage(message))
    throw new PermissionError("a program may not sign a system credential");
  const id = await loadOrCreate();
  await checkProgramMay(options.program, "sign");
  debugSignature("sign", !!options.program);
  return bytesToHex(
    await signBytes(id.nostrPrivKey, options.program ? programMessage(message) : message),
  );
}

/**
 * Whether `signature` (hex, as `sign` makes it) is `pubkey`'s signature of `message` in this caller's context.
 *
 * A program checks signatures over `utf8("yore-program:") + message`.
 * Desktop TypeScript with no program checks the original message bytes.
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
  options: SignOptions = {},
): Promise<boolean> {
  debugSignature("verify", !!options.program);
  try {
    return await verifyBytes(
      pubkey,
      options.program ? programMessage(message) : message,
      hexToBytes(signature),
    );
  } catch {
    return false;
  }
}
