// A letter's kind picks the card the recipient's Mail draws for it with
// another app's renderer (Calendar's invite, with Accept). Two rules keep
// it honest:
//
// - Who may put a kind on a letter (`checkLetterKind`): a program only the
//   kinds its own app declares (`mailKinds`). The desktop's own code and the
//   apps that ship with it are trusted like native apps.
// - Which kind a stored letter has (`vouchedKind`): letters are files a
//   program can write, so a kind counts only on a letter the service filed
//   under that signature, or on a draft that still holds exactly what the
//   service saved under that kind. Mail, a shipped app, sends a draft's kind
//   only as the service vouches for it, so no program can hand Mail a kind
//   through a file or a verb argument.

import type { Program } from "../../program/internal/program.ts";
import { programSpec } from "../../program/internal/program.ts";
import type { DraftKind, LedgerEntry } from "./ledger.ts";
import type { StoredEnvelope } from "./mail-model.ts";

/** Throws unless `program` may send a letter of `kind`. `kindsOf` is the
 *  kinds an app id declares. */
export function checkLetterKind(
  program: Program | undefined,
  kind: string | null | undefined,
  kindsOf: (app: string) => readonly string[],
): void {
  if (!kind || !program) return;
  const spec = programSpec(program);
  if (spec.trusted || spec.shipped) return;
  if (spec.app && kindsOf(spec.app).includes(kind)) return;
  const error = new Error(
    `Mail.send: a program may only send letters of the kinds its own app declares, not "${kind}".`,
  ) as Error & { code: string };
  error.code = "PERMISSION_DENIED";
  throw error;
}

/** Where a letter's kind is vouched from: the service's ledger, and the
 *  proof check. */
export interface KindSources {
  readonly filed: (id: string) => LedgerEntry | null;
  readonly draft: (id: string) => DraftKind | null;
  readonly verify: (envelope: StoredEnvelope) => Promise<boolean>;
}

/** The digest a draft's kind is saved with: every field a letter sent from
 *  it carries (not when it was saved). */
export async function draftDigest(envelope: StoredEnvelope): Promise<string> {
  const text = JSON.stringify([
    envelope.msgId,
    envelope.to,
    envelope.toName,
    envelope.subject,
    envelope.body,
    envelope.kind ?? null,
  ]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The kind of stored letter `id` as the service vouches for it, or null. */
export async function vouchedKind(
  id: string,
  envelope: StoredEnvelope,
  sources: KindSources,
): Promise<string | null> {
  const kind = envelope.kind || null;
  if (!kind) return null;
  if (envelope.proof) {
    const filed = sources.filed(id);
    return filed?.signature === envelope.proof.signature && (await sources.verify(envelope))
      ? kind
      : null;
  }
  const saved = sources.draft(id);
  return saved?.kind === kind && saved.digest === (await draftDigest(envelope)) ? kind : null;
}
