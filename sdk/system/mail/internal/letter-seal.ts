// A letter that one app sends another (it has a `kind`: a calendar's
// invitation, a map's directions) is not a text for people, and may hold a
// secret: an invitation has the password of its meeting's room. So its file
// says who wrote to whom, when, what kind it is and its subject, and has the
// rest sealed with a key of the user's own identity (own-seal.ts). A script
// that reads mail's folder, or somebody who gets a copy of it, has no more
// than that. In memory, and on its way, a letter is as it always was.
//
// The seal is of this letter: moved into another one, it opens nothing. One
// that this identity cannot open keeps its seal, and is never written anew.
//
// While mail's folder is synced nothing is sealed: a desktop that has it may
// have another identity, and could not open what this one sealed.

import { appDataFolder } from "../../files.ts";
import { current } from "../../identity/internal/keys.ts";
import { openForUser, sealFor, sealOwn, type TextFor } from "../../identity/internal/own-seal.ts";
import { syncedRoots } from "../../sync/internal/roots.ts";
import { isForApps, isLocked, type StoredEnvelope } from "./mail-model.ts";

const LABEL = "yore-mail-letter-file-v1";

const which = ({ msgId, from, to, kind }: StoredEnvelope): string[] =>
  [msgId, from, to, kind].map((value) => (typeof value === "string" ? value : ""));

/** Whether other desktops have mail's folder too, or one in it. Rejects when
 *  nobody can say. */
export async function isMailSynced(): Promise<boolean> {
  const mail = appDataFolder("mail");
  return (await syncedRoots()).some(
    ({ path }) => `${mail}/`.startsWith(`${path}/`) || path.startsWith(`${mail}/`),
  );
}

/** A letter as its file is to have it. Without an identity one that was never
 *  sealed is left as it is. */
export async function letterForFile(letter: StoredEnvelope): Promise<StoredEnvelope> {
  if (!isForApps(letter) || isLocked(letter)) return letter;
  const { body, sig, proof, sealed, ...outside } = letter;
  // (Where nobody can say, the next start writes it as it is to be.)
  if (await isMailSynced().catch(() => false))
    return letter.kind ? { ...outside, body, sig, proof } : letter;
  const key = current()?.nostrPrivKey;
  if (!key) {
    if (sealed === undefined) return letter;
    throw new Error("Mail: this letter was sealed, and there is no identity to seal it again.");
  }
  const secret = JSON.stringify({ body, sig, proof });
  return { ...outside, sealed: await sealOwn(key, LABEL, which(letter), secret) };
}

/** The letter that a file has. One that cannot be opened stays locked: it has
 *  no text, no signature and no proof. */
export async function letterFromFile(stored: StoredEnvelope): Promise<StoredEnvelope> {
  if (!isLocked(stored)) return stored;
  const outside = { ...stored, body: undefined, sig: undefined, proof: undefined };
  const secret =
    typeof stored.sealed === "string"
      ? await openForUser(LABEL, which(stored), stored.sealed)
      : null;
  if (secret === null) return outside;
  return { ...outside, ...(JSON.parse(secret) as StoredEnvelope), sealed: "" };
}

/** The text of a letter's file as the identity `to` is to have it, where that of
 *  `by` sealed it. */
export async function letterFileFor(
  text: string,
  to: Uint8Array | null,
  by: Uint8Array | null,
): Promise<TextFor> {
  let letter: StoredEnvelope | null;
  try {
    letter = JSON.parse(text) as StoredEnvelope | null;
  } catch {
    letter = null;
  }
  if (!letter || typeof letter.sealed !== "string" || !letter.sealed)
    return { text, closed: false };
  const { sealed } = letter;
  const anew = to && (await sealFor(to, by, LABEL, which(letter), sealed));
  if (!anew) return { text, closed: true };
  return {
    text: anew === sealed ? text : JSON.stringify({ ...letter, sealed: anew }),
    closed: false,
  };
}
