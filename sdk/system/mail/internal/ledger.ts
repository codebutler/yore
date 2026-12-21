// The mail service's own record of the letters it filed: each mailbox id
// it wrote on delivery (a letter that arrived for this desktop) or on send
// (a letter the user signed), with the signature it filed it under.
//
// Letters are files in mail's data folder, which programs can write, so a
// letter file proves nothing about where it came from. This record lives in
// the desktop's local storage under a key no program reaches (Prefs keeps
// programs under `yore.app.*`), and only what it lists gets a letter's card
// (previews.ts `mountLetterPreview`). Pure over the storage seam; the keys
// are mailbox ids.

import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";

const KEY = "yore.mail.ledger";

/** How the service filed a letter: delivered to the user, or sent by them. */
export type LetterRole = "received" | "sent";

/** One filed letter: its role, and the proof signature it was filed with. */
export interface LedgerEntry {
  readonly role: LetterRole;
  readonly signature: string;
}

function readAll(): Record<string, LedgerEntry> {
  const raw = readLocalStorage(KEY);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, LedgerEntry> = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const { role, signature } = value as { role?: unknown; signature?: unknown };
      if ((role === "received" || role === "sent") && typeof signature === "string")
        out[id] = { role, signature };
    }
    return out;
  } catch {
    return {};
  }
}

/** Remember that the service filed letter `id` as `role`, signed `signature`. */
export function recordLetter(id: string, role: LetterRole, signature: string): void {
  const all = readAll();
  all[id] = { role, signature };
  if (!writeLocalStorage(KEY, JSON.stringify(all)))
    console.warn("[mail] could not record a filed letter:", id);
}

/** Forget letter `id` (it was removed for good). */
export function forgetLetter(id: string): void {
  const all = readAll();
  if (!(id in all)) return;
  writeLocalStorage(
    KEY,
    JSON.stringify(Object.fromEntries(Object.entries(all).filter(([key]) => key !== id))),
  );
}

/** How the service filed letter `id`, or null when it never did. */
export function filedLetter(id: string): LedgerEntry | null {
  return readAll()[id] ?? null;
}

// A draft's kind, as the service saved it (`saveDraft`), with a digest of
// the letter it saved. A draft is an unsigned file a program could write
// itself, kind and all, and Mail sends what a draft says: so an unsigned
// letter's kind is reported only while the file still holds exactly what
// the service saved under that kind (mail.ts `item`). The entry goes when
// the draft does (removed, trashed, sent) or is saved without a kind.
const DRAFT_KINDS = "yore.mail.draftKinds";

/** A draft's kind as the service saved it, and the digest of that letter. */
export interface DraftKind {
  readonly kind: string;
  readonly digest: string;
}

function readDraftKinds(): Record<string, DraftKind> {
  const raw = readLocalStorage(DRAFT_KINDS);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, DraftKind> = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const { kind, digest } = value as { kind?: unknown; digest?: unknown };
      if (typeof kind === "string" && typeof digest === "string") out[id] = { kind, digest };
    }
    return out;
  } catch {
    return {};
  }
}

/** Remember that the service saved draft `id` with `kind` (null: none), its
 *  letter digesting to `digest`. */
export function recordDraftKind(id: string, kind: string | null, digest = ""): void {
  const all = readDraftKinds();
  if (kind === null && !(id in all)) return;
  const next = Object.fromEntries(Object.entries(all).filter(([key]) => key !== id));
  if (kind !== null) next[id] = { kind, digest };
  writeLocalStorage(DRAFT_KINDS, JSON.stringify(next));
}

/** Forget draft `id`'s kind (the draft is gone, or no longer a draft). */
export function forgetDraftKind(id: string): void {
  recordDraftKind(id, null);
}

/** The kind the service saved draft `id` with, and its digest, or null. */
export function draftKind(id: string): DraftKind | null {
  return readDraftKinds()[id] ?? null;
}
