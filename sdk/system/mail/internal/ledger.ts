// The mail service's own record of the letters it filed: each mailbox id
// it wrote on delivery (a letter that arrived for this desktop) or on send
// (a letter the user signed), with the signature it filed it under.
//
// Letters are files in mail's data folder, which programs can write, so a
// letter file proves nothing about where it came from. This record lives in
// the desktop's local storage under keys no program reaches (Prefs keeps
// programs under `yore.app.*`), and only what it lists gets a letter's card
// (previews.ts `mountLetterPreview`). Pure over the storage seam; the ids
// are mailbox ids.
//
// Each letter has a key of its own: where every app is a process, Mail,
// Calendar and Atlas file letters at once, and share these keys
// (sdk/platform/system-preferences.ts).

import {
  readLocalStorage,
  removeLocalStorage,
  writeLocalStorage,
} from "../../../platform/storage.ts";
import { systemPreferencePrefix } from "../../../platform/system-preferences.ts";

type Fields = Readonly<Record<string, unknown>>;

function record(value: unknown): Fields | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Fields) : null;
}

function readJson(key: string): Fields | null {
  const raw = readLocalStorage(key);
  if (!raw) return null;
  try {
    return record(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** One record per letter, under `prefix`; `formerly` is the one key that held
 *  them all, still read. */
function letterRecords(prefix: string, formerly: string) {
  const old = (id: string) => {
    const all = readJson(formerly);
    return all && Object.hasOwn(all, id) ? { all, entry: record(all[id]) } : null;
  };
  return {
    get: (id: string): Fields | null => readJson(prefix + id) ?? old(id)?.entry ?? null,
    set: (id: string, value: Fields): boolean =>
      writeLocalStorage(prefix + id, JSON.stringify(value)),
    remove(id: string): void {
      removeLocalStorage(prefix + id);
      const was = old(id);
      if (!was) return;
      const rest = Object.entries(was.all).filter(([key]) => key !== id);
      if (rest.length) writeLocalStorage(formerly, JSON.stringify(Object.fromEntries(rest)));
      else removeLocalStorage(formerly);
    },
  };
}

/** How the service filed a letter: delivered to the user, or sent by them. */
export type LetterRole = "received" | "sent";

/** One filed letter: its role, and the proof signature it was filed with. */
export interface LedgerEntry {
  readonly role: LetterRole;
  readonly signature: string;
}

const filed = letterRecords(systemPreferencePrefix("yore.mail.filed."), "yore.mail.ledger");

/** Remember that the service filed letter `id` as `role`, signed `signature`. */
export function recordLetter(id: string, role: LetterRole, signature: string): void {
  if (!filed.set(id, { role, signature }))
    console.warn("[mail] could not record a filed letter:", id);
}

/** Forget letter `id` (it was removed for good). */
export function forgetLetter(id: string): void {
  filed.remove(id);
}

/** How the service filed letter `id`, or null when it never did. */
export function filedLetter(id: string): LedgerEntry | null {
  const { role, signature } = filed.get(id) ?? {};
  return (role === "received" || role === "sent") && typeof signature === "string"
    ? { role, signature }
    : null;
}

// A draft's kind, as the service saved it (`saveDraft`), with a digest of
// the letter it saved. A draft is an unsigned file a program could write
// itself, kind and all, and Mail sends what a draft says: so an unsigned
// letter's kind is reported only while the file still holds exactly what
// the service saved under that kind (mail.ts `item`). The entry goes when
// the draft does (removed, trashed, sent) or is saved without a kind.
const kinds = letterRecords(systemPreferencePrefix("yore.mail.draftKind."), "yore.mail.draftKinds");

/** A draft's kind as the service saved it, and the digest of that letter. */
export interface DraftKind {
  readonly kind: string;
  readonly digest: string;
}

/** Remember that the service saved draft `id` with `kind` (null: none), its
 *  letter digesting to `digest`. */
export function recordDraftKind(id: string, kind: string | null, digest = ""): void {
  if (kind === null) kinds.remove(id);
  else kinds.set(id, { kind, digest });
}

/** Forget draft `id`'s kind (the draft is gone, or no longer a draft). */
export function forgetDraftKind(id: string): void {
  recordDraftKind(id, null);
}

/** The kind the service saved draft `id` with, and its digest, or null. */
export function draftKind(id: string): DraftKind | null {
  const { kind, digest } = kinds.get(id) ?? {};
  return typeof kind === "string" && typeof digest === "string" ? { kind, digest } : null;
}
