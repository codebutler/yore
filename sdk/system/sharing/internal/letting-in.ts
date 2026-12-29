// The switches that let somebody else into this computer (file sharing, the
// shell, the web site) are the user's to turn on: a yes to "change what this
// computer shares" is not yet one to letting people in, and it is given once
// for all that comes after it.
import { programSpec, type Program } from "../../program/internal/program.ts";
import { PermissionError } from "../../scripting/internal/permissions.ts";

/** Throws for a program that did not come with Yore. It may ask to turn one
 *  off, which this has no part in. */
export function mustBeTurnedOnByUser(program: Program | undefined, what: string): void {
  if (!program) return;
  const { trusted, shipped } = programSpec(program);
  if (trusted || shipped) return;
  throw new PermissionError(
    `only the user can turn on ${what}, in Settings ▸ YoreNet ▸ Sharing (a program may turn it off)`,
  );
}
