// What a program has been allowed to do as the user, as the program itself
// sees it: its own saved answers, and giving one up. The prompts and the
// saved map are scripting/internal/permissions.ts; Settings ▸ Security lists
// and changes every program's (through sdk/system/scripting.ts, which is not
// a Wren module). Wren's Security is generated from this file.

/**
 * A program's own permissions: what the user has said it may (or may not) do as them.
 *
 * The first time a program signs, sends mail, posts to Nostr, chats or
 * shares a session as the user, the user is asked; "Always" and "Never" are
 * remembered by the program's name and folder. A program can read its own
 * answers and give an Always up (the next use asks again), never grant itself one
 * or see another program's. A program with no file yet is asked every run,
 * so it has none saved.
 *
 * @example
 * ```wren
 * import "system/security" for Security
 * for (grant in Security.grants()) System.print("%(grant.action): %(grant.value)")
 * System.print(Security.revoke("mail")) //> false
 * ```
 *
 * @wren-service
 */

import type { Program, ProgramSpec } from "./program/internal/program.ts";
import { programSpec } from "./program/internal/program.ts";
import {
  PROGRAM_ACTIONS,
  decisionSubject,
  isProgramAction,
  loadPermissions,
  programActionKey,
  setPermission,
  type ProgramAction,
} from "./scripting/internal/permissions.ts";

import { networkKey } from "./scripting/internal/program-network.ts";

const keyOf = (action: ProgramAction, spec: ProgramSpec): Promise<string> =>
  action === "internet" ? networkKey(spec) : Promise.resolve(programActionKey(action, spec));

/** One thing the user has answered for this program. */
export interface ProgramGrant {
  /** What it is: "sign", "mail", "nostr", "nostr-account", "nostr-dms", "nostr-settings", "chat", "news", "calendar", "yorelink" or "internet". */
  readonly action: string;
  /** What it lets the program do, as the prompt said it ("send mail as you"). */
  readonly doing: string;
  /** "always" or "never". */
  readonly value: string;
}

/** Who is asking (the caller supplies it). */
export interface SecurityOptions {
  /** The program whose grants these are. */
  readonly program?: Program;
}

/** The answers the user has saved for this program (none for the desktop's own code). */
export async function grants(options: SecurityOptions = {}): Promise<ProgramGrant[]> {
  if (!options.program) return [];
  const spec = programSpec(options.program);
  if (!spec.path && !spec.source) return [];
  const out: ProgramGrant[] = [];
  for (const { appId: key, value } of await loadPermissions()) {
    const subject = decisionSubject(key);
    if (subject.kind !== "program") continue;
    if (key !== (await keyOf(subject.action, spec))) continue;
    out.push({ action: subject.action, doing: PROGRAM_ACTIONS[subject.action].doing, value });
  }
  return out;
}

/**
 * Gives up this program's Always for `action`, so the next use asks again; false when it had none.
 *
 * A Never stays: only the user takes it back, in Settings ▸ Security.
 */
export async function revoke(action: string, options: SecurityOptions = {}): Promise<boolean> {
  if (!options.program || !isProgramAction(action)) return false;
  const spec = programSpec(options.program);
  if (!spec.path && !spec.source) return false;
  const key = await keyOf(action, spec);
  if (!(await loadPermissions()).some((p) => p.appId === key && p.value === "always")) return false;
  await setPermission(key, "ask");
  return true;
}
