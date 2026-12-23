// Whether a program made from a user's file may start: a Wren script, or an
// app made in Wrench. This is the one gate, asked where the program's text is
// read (sdk/wren/droplets.ts for a script, sdk/wren/runtime/made-app.ts for an
// app), so no way of launching goes round it. A program written or made on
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
// before. Run in Scribe or Wrench is the user running the text in front of
// them, and does not come here; nor does an app the desktop ships.

import { YoreError } from "../../../std/errors.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";
import {
  askPermission,
  createPermissionGate,
  loadPermissions,
  PermissionError,
  scriptRunKey,
  setPermission,
} from "./permissions.ts";
import { dropletWorkerTransport } from "./droplet-transport.ts";

/** The libraries a project brings, by path. */
export type Libraries = Readonly<Record<string, string>>;

/** A program about to start from a file. */
export interface FileProgram {
  readonly kind: "script" | "app";
  /** What the question calls it. */
  readonly name: string;
  /** Its file. */
  readonly path: string;
  /** The script, or the project. */
  readonly text: string;
  readonly libraries?: Libraries;
}

/** The digests of what was written here, by who wrote it (a file's id, a made
 *  app), the oldest first. */
const WRITTEN_KEY = "yore.scripts.written";
/** Past this many the oldest are forgotten, and asked about again. */
const MAX_WRITTEN = 500;

/** One digest of the whole program: its text, and each library with its path,
 *  every part after its length, so nothing can stand for another cut. A
 *  library is never known by itself: one somebody else wrote stays theirs,
 *  whatever app made here uses it. */
async function digestOf(text: string, libraries: Libraries = {}): Promise<string> {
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
 * not make it the user's. `libraries`: those its file keeps, for a made app.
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
    const before = await digestOf(from, libraries);
    if (from !== "" && !writtenHere(before) && (await savedAnswer(before)) !== "always") return;
    keepWritten(fileId, await digestOf(to, libraries));
  });
}

/** Make App made app `id` from a project and its libraries. */
export function noteAppMade(id: string, project: string, libraries: Libraries): Promise<void> {
  const remote = dropletWorkerTransport();
  if (remote) return remote.noteAppMade(id, project, libraries);
  return note(async () => {
    keepWritten(`app:${id}`, await digestOf(project, libraries));
  });
}

/** Where a program is, for the question. */
async function whereabouts(path: string): Promise<string> {
  if (path.startsWith("/Neighbors/"))
    return `It is on your neighbor ${path.split("/")[2] ?? ""}’s computer.`;
  const { isEjectable, listMounts } = await import("../../files.ts");
  const volume = listMounts()
    .map((mount) => mount.path)
    .find((mount) => path.startsWith(`${mount}/`) && isEjectable(mount));
  if (volume) return `It is on ${volume.slice(volume.lastIndexOf("/") + 1)}, a disc or drive.`;
  const folder = path.slice(0, path.lastIndexOf("/"));
  return `It is in ${folder || "/"}, and may not have been written on this computer.`;
}

/**
 * Resolves when the program may start, asking the user the first time when it
 * was not written on this computer. Rejects when it may not: quietly when the
 * user has just said so, with a message for a saved Never.
 */
export async function checkMayStart(program: FileProgram, ask = askPermission): Promise<void> {
  const { name, path, text, libraries } = program;
  await noting;
  if (text === "") return;
  const hash = await digestOf(text, libraries);
  if (writtenHere(hash)) return;
  const key = scriptRunKey(hash, name);
  const saved = await savedAnswer(hash);
  if (saved === "never")
    throw new PermissionError(
      `You chose never to run this ${program.kind}. Settings ▸ Security changes that.`,
    );
  const gate = createPermissionGate({
    load: () => (saved ? { [key]: saved } : {}),
    save: (answers) => {
      const answer = answers[key];
      if (answer === "always" || answer === "never") return setPermission(key, answer);
      return undefined;
    },
    ask: async () =>
      ask(
        program.kind === "script" ? "Run Script" : "Run App",
        "Allow ",
        name,
        ` to run? ${await whereabouts(path)}`,
      ),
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
