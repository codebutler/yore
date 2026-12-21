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

// A draft's kind, as the service saved it after checking who asked
// (`saveDraft`, kinds.ts). A draft is an unsigned file a program could
// write itself, kind and all, and Mail sends what a draft says: so an
// unsigned letter's kind is reported only when the service saved that kind
// for that id.
const DRAFT_KINDS = "yore.mail.draftKinds";

function readDraftKinds(): Record<string, string> {
  const raw = readLocalStorage(DRAFT_KINDS);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

/** Remember the kind the service saved draft `id` with (null: none). */
export function recordDraftKind(id: string, kind: string | null): void {
  const all = readDraftKinds();
  if (kind === null && !(id in all)) return;
  const next = Object.fromEntries(Object.entries(all).filter(([key]) => key !== id));
  if (kind !== null) next[id] = kind;
  writeLocalStorage(DRAFT_KINDS, JSON.stringify(next));
}

/** The kind the service saved draft `id` with, or null. */
export function draftKind(id: string): string | null {
  return readDraftKinds()[id] ?? null;
}
