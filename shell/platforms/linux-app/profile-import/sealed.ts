// What an app seals in its files with the key of the user's identity: the text of
// letters between apps, and the passwords of meetings' rooms. In a profile that is
// the identity it was exported from, which need not be who the user is here. So a
// file is sealed anew for them on its way, when the profile's keys are open.
import { eventFileFor } from "../../../../sdk/lib/calendar/internal/room-seal.ts";
import type { TextFor } from "../../../../sdk/system/identity/internal/own-seal.ts";
import { letterFileFor } from "../../../../sdk/system/mail/internal/letter-seal.ts";

/** By the app whose data it is. */
const SEALS: Readonly<
  Record<string, (text: string, to: Uint8Array | null, by: Uint8Array | null) => Promise<TextFor>>
> = { mail: letterFileFor, calendar: eventFileFor };

export interface Brought {
  readonly bytes: Uint8Array;
  /** Something in it stays closed to who the user is. */
  readonly closed: boolean;
}

/** `bytes`, a file of `app`'s data, as the identity `to` is to have it, where that
 *  of `by` sealed something in it. */
export async function sealedFor(
  app: string | null,
  bytes: Uint8Array,
  to: Uint8Array | null,
  by: Uint8Array | null,
): Promise<Brought> {
  const seal = app !== null && Object.hasOwn(SEALS, app) ? SEALS[app] : undefined;
  if (!seal) return { bytes, closed: false };
  const text = new TextDecoder().decode(bytes);
  if (!text.includes('"sealed"')) return { bytes, closed: false };
  const { text: anew, closed } = await seal(text, to, by);
  return { bytes: anew === text ? bytes : new TextEncoder().encode(anew), closed };
}
