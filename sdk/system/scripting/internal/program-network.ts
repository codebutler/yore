// Whether a program may use the network: `Http` (net/http) for anything that is
// not Yore's own site, and `Socket` (net/socket) for connecting. The user is
// asked once. For a program started from a file that is at its first run, where
// the one question says so when the text imports either (script-run.ts); for any
// other, when it first tries. What the user wrote here and what comes with Yore
// is not asked about.
//
// The answer belongs to the text, as the one about running does, and to the name
// and folder of a program that is being edited. A saved Never comes before
// everything: the program goes on, and its call fails with an error.

import {
  programSpec,
  type Program,
  type ProgramSource,
  type ProgramSpec,
} from "../../program/internal/program.ts";
import { checkProgramMay, loadPermissions, programActionKey } from "./permissions.ts";
import { networkKeyOf, programDigest, takeOnceWithNetwork, wasWrittenHere } from "./script-run.ts";

/** The key a program's answer about the network is saved under. */
export async function networkKey(spec: ProgramSpec): Promise<string> {
  const source = spec.source?.();
  if (!source || source.edited) return programActionKey("internet", spec);
  const prefix = networkKeyOf(await programDigest(source.text, source.libraries), "");
  // Whatever the program was called then.
  const saved = (await loadPermissions()).find(({ appId }) => appId.startsWith(prefix));
  return saved?.appId ?? prefix + (spec.title || "Program");
}

/** The programs running that were let run once with the network. */
const once = new WeakSet<Program>();

/** Whether nobody has to be asked: the user wrote it here, or the question before
 *  this run counts for the network too. */
async function needsNoQuestion(program: Program, source: ProgramSource): Promise<boolean> {
  if (once.has(program)) return true;
  if (await takeOnceWithNetwork(source)) {
    once.add(program);
    return true;
  }
  const { own, ...rest } = source;
  if (!own) return wasWrittenHere(rest);
  if (!(await own)) return false;
  const libraries = (rest.imported ?? []).map((text) => wasWrittenHere({ text }));
  return (await Promise.all(libraries)).every(Boolean);
}

/** Asks whether the program may use the network when it has to; a refusal is a
 *  PermissionError. The desktop's own code passes no program. */
export async function checkMayUseNetwork(program: Program | undefined): Promise<void> {
  if (!program) return;
  const spec = programSpec(program);
  if (spec.trusted || spec.shipped || spec.packaged) return;
  const key = await networkKey(spec);
  const source = spec.source?.();
  const answered = (await loadPermissions()).some(({ appId }) => appId === key);
  if (!answered && source && (await needsNoQuestion(program, source))) return;
  await checkProgramMay(program, "internet", { key });
}
