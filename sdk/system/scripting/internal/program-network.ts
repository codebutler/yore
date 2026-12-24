// Whether a program may use the network: `Http` (net/http) for anything that is
// not Yore's own site, `Socket` (net/socket) for connecting, `Rooms` (net/rooms)
// for joining, Remote Desktop, and what its widgets show from the web
// (gui/internal/web-access.ts). The user is asked once. For a program started
// from a file that is at its first run, where the one question says so when the
// text imports one of these (script-run.ts); for any other, when it first tries.
// What the user wrote here and what comes with Yore is not asked about.
//
// The answer belongs to the text, as the one about running does, and to the name
// and folder of a program that is being edited. A saved Never comes before
// everything: the program goes on, and its call fails with an error.

import {
  answersAboutNetwork,
  programSpec,
  type Program,
  type ProgramSource,
  type ProgramSpec,
} from "../../program/internal/program.ts";
import {
  checkProgramMay,
  loadPermissions,
  PermissionError,
  programActionKey,
} from "./permissions.ts";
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

/** Whether each program running was let run once with the network: looked up
 *  once, since that is good for one run and two calls may ask together. */
const once = new WeakMap<Program, Promise<boolean>>();

/** The programs running whose question was closed without an answer. */
const closed = new WeakSet<Program>();

/** Whether nobody has to be asked: the user wrote it here, or the question before
 *  this run counts for the network too. */
async function needsNoQuestion(program: Program, source: ProgramSource): Promise<boolean> {
  let letRun = once.get(program);
  if (!letRun) once.set(program, (letRun = takeOnceWithNetwork(source)));
  if (await letRun) return true;
  const { own, ...rest } = source;
  if (!own) return wasWrittenHere(rest);
  if (!(await own)) return false;
  const libraries = (rest.imported ?? []).map((text) => wasWrittenHere({ text }));
  return (await Promise.all(libraries)).every(Boolean);
}

/** Whether the program may use the network without a question about it now. */
export async function mayUseNetworkUnasked(program: Program): Promise<boolean> {
  if (!answersAboutNetwork(program)) return true;
  const spec = programSpec(program);
  const key = await networkKey(spec);
  const saved = (await loadPermissions()).find(({ appId }) => appId === key);
  if (saved) return saved.value === "always";
  const source = spec.source?.();
  return source !== undefined && (await needsNoQuestion(program, source));
}

/** Asks whether the program may use the network when it has to; a refusal is a
 *  PermissionError. The desktop's own code passes no program. */
export async function checkMayUseNetwork(program: Program | undefined): Promise<void> {
  if (!program || !answersAboutNetwork(program)) return;
  const spec = programSpec(program);
  const key = await networkKey(spec);
  const source = spec.source?.();
  const answered = (await loadPermissions()).some(({ appId }) => appId === key);
  if (!answered && source && (await needsNoQuestion(program, source))) return;
  if (!answered && closed.has(program))
    throw new PermissionError(
      `${spec.title || spec.path} is not allowed to use the network: the question was closed`,
    );
  try {
    await checkProgramMay(program, "internet", { key });
  } catch (error) {
    // A program that tries again does not ask again until its next run. A saved
    // Never is looked up each time instead, since it can be taken back.
    const saved = (await loadPermissions()).some(({ appId }) => appId === key);
    if (error instanceof PermissionError && !saved) closed.add(program);
    throw error;
  }
}
