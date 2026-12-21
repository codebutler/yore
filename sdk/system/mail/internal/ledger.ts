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
