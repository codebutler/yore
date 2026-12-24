// A letter's kind picks the card the recipient's Mail draws for it with
// another app's renderer (Calendar's invite, with Accept). Three rules
// keep it honest:
//
// - Who may put a kind on a letter (`checkLetterKind`): a program only the
//   kinds its own app declares (`mailKinds`). The desktop's own code and the
//   apps that ship with it are trusted like native apps.
// - Who is given the text of a letter with a kind (`mayUseKind`): the same
//   programs, and no script of the user's. Everyone sees who sent it, when,
//   its subject and its kind.
// - Which kind a stored letter has (`vouchedKind`): letters are files a
//   program can write, so a kind counts only on a letter the service filed
//   under that signature, or on a draft that still holds exactly what the
//   service saved under that kind. Mail, a shipped app, sends a draft's kind
//   only as the service vouches for it, so no program can hand Mail a kind
//   through a file or a verb argument.

import { makeProgram, type Program, programSpec } from "../../program/internal/program.ts";
import type { DraftKind, LedgerEntry } from "./ledger.ts";
import type { StoredEnvelope } from "./mail-model.ts";

/** The kinds an app id declares. */
export type KindsOf = (app: string) => readonly string[];

/** Whom another thread is told of in a program's place: the app whose kinds it
 *  may use, or null for one that may use every kind. */
export interface KindUser {
  readonly app: string;
}

export function kindUser(program: Program | undefined): KindUser | null {
  if (!program) return null;
  const { app, shipped, trusted } = programSpec(program);
  return shipped || trusted ? null : { app: app ?? "" };
}

/** A program that may use what `user` may, for a question on its behalf. */
export function programFor(user: KindUser | null): Program | undefined {
  return user ? makeProgram({ title: "Mail", path: "", app: user.app, end() {} }) : undefined;
}

/** Whether `program` may write and read letters of `kind`: the desktop's own
 *  code, what ships with it, and an app that declares the kind. */
export function mayUseKind(program: Program | undefined, kind: string, kindsOf: KindsOf): boolean {
  const user = kindUser(program);
  return !user || (user.app !== "" && kindsOf(user.app).includes(kind));
}

/** Throws unless `program` may send a letter of `kind`. */
export function checkLetterKind(
  program: Program | undefined,
  kind: string | null | undefined,
  kindsOf: KindsOf,
): void {
  if (!kind || mayUseKind(program, kind, kindsOf)) return;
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
