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

import { current, loadOrCreate } from "../../identity/internal/keys.ts";
import { openOwn, sealOwn } from "../../identity/internal/own-seal.ts";
import { isForApps, isLocked, type StoredEnvelope } from "./mail-model.ts";

const LABEL = "yore-mail-letter-file-v1";

const which = ({ msgId, from, to, kind }: StoredEnvelope): string[] =>
  [msgId, from, to, kind].map((value) => (typeof value === "string" ? value : ""));

/** A letter as its file is to have it. Without an identity one that was never
 *  sealed is left as it is. */
export async function letterForFile(letter: StoredEnvelope): Promise<StoredEnvelope> {
  if (!isForApps(letter) || isLocked(letter)) return letter;
  const { body, sig, proof, sealed, ...outside } = letter;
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
  const me = current() ?? (await loadOrCreate().catch(() => null));
  const secret =
    me && typeof stored.sealed === "string"
      ? await openOwn(me.nostrPrivKey, LABEL, which(stored), stored.sealed)
      : null;
  if (secret === null) return outside;
  return { ...outside, ...(JSON.parse(secret) as StoredEnvelope), sealed: "" };
}
