// Whether a program made from a user's file may start: a droplet or other Wren
// script opened from Filer, or an app made in Wrench. The gate is asked where
// the program's text is read (sdk/wren/droplets.ts for a script,
// sdk/wren/runtime/made-app.ts for an app), so no way of launching those two
// goes round it. An app that runs scripts of its own from files has to ask it
// too, as Buzz does for its Scripts folder (apps/buzz/scripts/index.ts). Slide's button scripts and a web page's have no desktop
// library, and are not asked about. A program written or made on
// this computer starts with no question; any other is asked about the first
// time, and the answer is kept with the user's other script permissions
// (permissions.ts), by what the program is and not by its path: a renamed copy
// is the same program, and a changed one is another.
//
// Nothing in the file system says where a file came from: a download, a
// file out of an archive and one copied from a neighbor all end up as plain
// records, and what a record says about itself came with it. So "written
// here" is only what the writing program itself told us as it wrote: Scribe
// and Wrench of an edit, Make App of an app. That is kept on this computer by
// the text (`WRITTEN_KEY`), never in the file, so a change by any other way
// (a sync, a neighbor's write, a download over it) is a program not seen
// before. Run in Scribe is the user running the text in front of them, and
// does not come here; nor does an app the desktop ships. Run in Wrench does:
// a project is more than what is in front, and scripts, partners and other
// people's libraries change it.

import { YoreError } from "../../../std/errors.ts";
import { quotedName } from "../../../std/shown-name.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";
import { systemPreference } from "../../../platform/system-preferences.ts";
import {
  askPermission,
  createPermissionGate,
  loadPermissions,
  PermissionError,
  scriptRunKey,
  setPermission,
} from "./permissions.ts";
import type { DialogParent } from "../../dialog.ts";
import type { ProgramSource } from "../../program/internal/program.ts";
import { dropletWorkerTransport } from "./droplet-transport.ts";

/** The libraries a project brings, by path. */
export type Libraries = Readonly<Record<string, string>>;

/** A program about to start from a file. */
export interface FileProgram {
  /** A library is asked about by itself, for every program that imports it. */
  readonly kind: "script" | "app" | "library";
  /** What the question calls it. */
  readonly name: string;
  /** Its file. */
  readonly path: string;
  /** The script, or the project. */
  readonly text: string;
  readonly libraries?: Libraries;
  /** The programs that changed it since the user last saved it, by name ("":
   *  not known), for the question. */
  readonly changedBy?: readonly string[];
  /** The window the user starts it in, which the question is a sheet on. */
  readonly parent?: DialogParent;
}

/** Why the user is asked, as the question ends. */
function whyAsked({ changedBy = [] }: FileProgram): string {
  if (!changedBy.length) return "It may not have been written on this computer.";
  const names = changedBy.map((name) => quotedName(name));
  const known = names.filter(Boolean);
  if (known.length < names.length) known.push(known.length ? "a script" : "A script");
  return `${known.join(" and ")} changed it since you last saved it.`;
}

/** The digests of what was written here, by who wrote it (a file's id, a made
 *  app), the oldest first. */
const WRITTEN_KEY = systemPreference("yore.scripts.written");
/** Kept for a file in a digest's place: it held a text that is not the user's. */
const THEIRS = "theirs";
/** Past this many the oldest are forgotten, and asked about again. */
const MAX_WRITTEN = 500;

/** One digest of the whole program: its text, and each library with its path,
 *  every part after its length, so nothing can stand for another cut. A
 *  library is never known by itself: one somebody else wrote stays theirs,
 *  whatever app made here uses it. */
export async function programDigest(text: string, libraries: Libraries = {}): Promise<string> {
  const pairs = Object.entries(libraries).sort(([a], [b]) => (a < b ? -1 : 1));
  const whole = [text, ...pairs.flat()].map((part) => `${String(part.length)}:${part}`).join("");
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(whole));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

function written(): Map<string, string> {
  try {
    const entries: unknown = JSON.parse(readLocalStorage(WRITTEN_KEY) ?? "[]");
    if (!Array.isArray(entries)) return new Map();
    return new Map(
      entries.filter(
        (e): e is [string, string] =>
          Array.isArray(e) && typeof e[0] === "string" && typeof e[1] === "string",
      ),
    );
  } catch {
    return new Map();
  }
}

function writtenHere(hash: string): boolean {
  return [...written().values()].includes(hash);
}

function keepWritten(owner: string, hash: string): void {
  const all = written();
  all.delete(owner);
  all.set(owner, hash);
  writeLocalStorage(WRITTEN_KEY, JSON.stringify([...all].slice(-MAX_WRITTEN)));
}

/** The answer saved for a program, whatever it was called then. */
async function savedAnswer(hash: string): Promise<"always" | "never" | undefined> {
  const prefix = scriptRunKey(hash, "");
  return (await loadPermissions()).find(({ appId }) => appId.startsWith(prefix))?.value;
}

/** What starting a program from a file would do now: it may start, the user
 *  has to be asked, or they said never. Asks nothing, for a list of programs
 *  that waits with the unknown ones instead of asking about each. */
export async function mayStart(
  program: Pick<FileProgram, "text" | "libraries">,
): Promise<"yes" | "ask" | "never"> {
  await noting;
  if (program.text === "") return "yes";
  return standing(await programDigest(program.text, program.libraries));
}

/** What is known of a program. A Never stands above having written it. */
async function standing(hash: string): Promise<"yes" | "ask" | "never"> {
  const saved = await savedAnswer(hash);
  if (saved === "never") return "never";
  return saved === "always" || writtenHere(hash) ? "yes" : "ask";
}

let noting: Promise<void> = Promise.resolve();

/** One note at a time; a program starting waits for them. */
function note(step: () => Promise<void>): Promise<void> {
  const done = noting.then(step);
  noting = done.catch(() => {});
  return done;
}

/**
 * An editor saved a file the user edited: `from` is the text it was, `to` the
 * text it is now. It was written here when the text it came from was, or was
 * empty, or is one the user always allows: editing a stranger's script does
 * not make it the user's, and neither does emptying it: the file is somebody
 * else's until it holds a text that may start. `libraries`: those its file
 * keeps, for a made app.
 */
export function noteScriptEdited(
  fileId: string,
  from: string,
  to: string,
  libraries: Libraries = {},
): Promise<void> {
  const remote = dropletWorkerTransport();
  if (remote) return remote.noteScriptEdited(fileId, from, to, libraries);
  return note(async () => {
    const own =
      from === ""
        ? written().get(fileId) !== THEIRS
        : (await standing(await programDigest(from, libraries))) === "yes";
    const now = await programDigest(to, libraries);
    keepWritten(fileId, own && (await savedAnswer(now)) !== "never" ? now : THEIRS);
  });
}

/** The saved-decision key for a program's use of the network, by its digest. */
export function networkKeyOf(digest: string, name: string): string {
  return `internet:${digest}/${name}`;
}

/** Whether a text, or a library of it, imports what reaches the network. Only
 *  for what the first question says: one that gets there in another way is asked
 *  about when it does. */
export function importsNetwork(text: string, libraries: Libraries = {}): boolean {
  return [text, ...Object.values(libraries)].some((source) =>
    /\bimport\s+\\?"net\/(?:http|socket|rooms|remote-desktop-client)\\?"/.test(source),
  );
}

/** The programs let run once, by a question that said they can use the network:
 *  each until the run it was for has asked, or the next one starts. */
const onceWithNetwork = new Set<string>();

/** Whether the question before this run of the program said that it can use the
 *  network, and the user let it run once. Good for one run, which keeps it. */
export async function takeOnceWithNetwork(source: ProgramSource): Promise<boolean> {
  return (
    !source.edited && onceWithNetwork.delete(await programDigest(source.text, source.libraries))
  );
}

/** Whether a program and every library it reads were written on this computer.
 *  One with no text is not known. */
export async function wasWrittenHere(source: ProgramSource): Promise<boolean> {
  const remote = dropletWorkerTransport();
  if (remote) return remote.wasWrittenHere(source);
  await noting;
  if (source.text === "") return false;
  const imported = (source.imported ?? []).map((text) => programDigest(text));
  const all = await Promise.all([programDigest(source.text, source.libraries), ...imported]);
  if (!all.every(writtenHere)) return false;
  return !(await Promise.all(all.map(savedAnswer))).includes("never");
}

/**
 * Make App made app `id`, a project and its libraries, out of `from`: the text
 * the project's file holds, with the libraries it imports in `imported`. The
 * app is the user's when all of that may start without a question; one made
 * from somebody else's project, or with their library, is asked about.
 */
export function noteAppMade(
  id: string,
  project: string,
  libraries: Libraries,
  from: ProgramSource,
): Promise<void> {
  const remote = dropletWorkerTransport();
  if (remote) return remote.noteAppMade(id, project, libraries, from);
  return note(async () => {
    if (from.text === "") return;
    const parts = await Promise.all([
      programDigest(from.text, from.libraries),
      ...(from.imported ?? []).map((text) => programDigest(text)),
    ]);
    if (!(await Promise.all(parts.map(standing))).every((known) => known === "yes")) return;
    const made = await programDigest(project, libraries);
    if ((await savedAnswer(made)) !== "never") keepWritten(`app:${id}`, made);
  });
}

/**
 * Resolves when the program may start, asking the user the first time when it
 * was not written on this computer. Rejects when it may not: quietly when the
 * user has just said so, with a message for a saved Never.
 */
export async function checkMayStart(program: FileProgram, ask = askPermission): Promise<void> {
  const { name, path, text, libraries, parent } = program;
  const hash = await programDigest(text, libraries);
  onceWithNetwork.delete(hash);
  const answer = await mayStart(program);
  if (answer === "yes") return;
  if (answer === "never")
    throw new PermissionError(
      `You chose never to run this ${program.kind}. Settings ▸ Security changes that.`,
    );
  const key = scriptRunKey(hash, name);
  const networkKey = networkKeyOf(hash, name);
  // Unless there is an answer about that already.
  const network =
    importsNetwork(text, libraries) &&
    !(await loadPermissions()).some(({ appId }) => appId.startsWith(networkKeyOf(hash, "")));
  const gate = createPermissionGate({
    load: () => ({}),
    save: (answers) => {
      const saved = answers[key];
      if (saved === "always" || saved === "never") return setPermission(key, saved);
      return undefined;
    },
    ask: async () => {
      const answer = await ask(
        { script: "Run Script", app: "Run App", library: "Use Library" }[program.kind],
        "Allow ",
        name,
        ` to run? ${whyAsked(program)}${network ? " It can also use the network." : ""}`,
        { path, parent },
      );
      if (network && answer === "always") await setPermission(networkKey, answer);
      if (network && answer === "once") onceWithNetwork.add(hash);
      return answer;
    },
    denied: () => `${name} is not allowed to run`,
  });
  try {
    await gate.check(key, "run", name);
  } catch (error) {
    // The user's own answer is no failure to report (launch-failure.ts).
    if (error instanceof PermissionError) throw new YoreError(error.message, "CANCELLED");
    throw error;
  }
}

/** Answers given ahead of a start (a saver, whose own start would ask behind
 *  the saver): the program each app id may start with, once. */
const ahead = new Map<string, string>();

/** The questions of `mayStartAhead` that wait for an answer, by app and program. */
const askedAhead = new Map<string, Promise<void>>();

/** Whether app `id` may start with this program, asking now when `ask`. An
 *  answer of Once holds for its next start (`checkStartAhead`). Asked again
 *  while the question is open, it has the same answer. */
export async function mayStartAhead(
  id: string,
  program: FileProgram,
  ask: boolean,
  question = askPermission,
): Promise<boolean> {
  const hash = await programDigest(program.text, program.libraries);
  if (ahead.get(id) === hash) return true;
  if (!ask) return (await mayStart(program)) === "yes";
  const key = `${id}\n${hash}`;
  let asked = askedAhead.get(key);
  if (!asked) {
    asked = checkMayStart(program, question)
      .then(async () => {
        if ((await mayStart(program)) !== "yes") ahead.set(id, hash);
      })
      .finally(() => {
        askedAhead.delete(key);
      });
    askedAhead.set(key, asked);
  }
  await asked;
  return true;
}

/** `checkMayStart` for an app that may have been asked about ahead. */
export async function checkStartAhead(
  id: string,
  program: FileProgram,
  question = askPermission,
): Promise<void> {
  const hash = await programDigest(program.text, program.libraries);
  const asked = ahead.get(id) === hash;
  ahead.delete(id);
  if (!asked) await checkMayStart(program, question);
}
