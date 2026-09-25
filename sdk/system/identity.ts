// Identity: who this desktop's user is. The x-only public key (64-hex) is
// the stable user identity; the private half and everything that uses it
// live in identity/internal/keys.ts, out of reach of programs and Wren.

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
 * @wren-service Identity
 */

import { current, loadOrCreate, saveIdentityFields } from "./identity/internal/keys.ts";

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
