// Which programs may put a kind on a letter they send. A letter's kind
// picks the card the recipient's Mail draws for it with another app's
// renderer (Calendar's invite, with Accept), so a program may only use the
// kinds its own app declares (`mailKinds`). The desktop's own code and the
// apps that ship with it are trusted like native apps: Mail sends the kinds
// other apps hand it (Atlas's directions through Mail.compose).

import type { Program } from "../../program/internal/program.ts";
import { programSpec } from "../../program/internal/program.ts";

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
