// Whether a script may run. A script runs with no question when it was
// written on this computer; any other is asked about the first time, and the
// answer is kept with the user's other script permissions (permissions.ts),
// by the script's text and not by its path: a renamed copy is the same
// script, and a changed one is another.
//
// Nothing in the file system says where a file came from: a download, a
// file out of an archive and one copied from a neighbor all end up as plain
// records, and what a record says about itself came with it. So "written
// here" is only what Scribe saw: a script begun empty in Scribe on this
// computer, or one the user allowed, and edited in Scribe from there. That is
// kept on this computer, by the text (`WRITTEN_KEY`), never in the file.
// Scribe's own Run is the user running the text in front of them: it does not
// come here.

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

/** What Scribe wrote here: the digest of each script's latest text, by its
 *  file's id, the oldest first. */
const WRITTEN_KEY = "yore.scripts.written";
/** Past this many the oldest are forgotten, and asked about again. */
const MAX_WRITTEN = 500;

async function digest(source: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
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

/** The answer saved for a script's text, whatever it was called then. */
async function savedAnswer(hash: string): Promise<"always" | "never" | undefined> {
  const prefix = scriptRunKey(hash, "");
  return (await loadPermissions()).find(({ appId }) => appId.startsWith(prefix))?.value;
}

let noting: Promise<void> = Promise.resolve();

/**
 * Scribe saved a script the user edited: `from` is the text it was, `to` the
 * text it is now. It was written here when the text it came from was.
 */
export function noteScriptEdited(fileId: string, from: string, to: string): Promise<void> {
  const remote = dropletWorkerTransport();
  if (remote) return remote.noteScriptEdited(fileId, from, to);
  const step = noting.then(async () => {
    const before = await digest(from);
    const scripts = written();
    if (
      from !== "" &&
      ![...scripts.values()].includes(before) &&
      (await savedAnswer(before)) !== "always"
    )
      return;
    scripts.delete(fileId);
    scripts.set(fileId, await digest(to));
    writeLocalStorage(WRITTEN_KEY, JSON.stringify([...scripts].slice(-MAX_WRITTEN)));
  });
  noting = step.catch(() => {});
  return step;
}

/** Where a script is, for the question. */
async function whereabouts(path: string): Promise<string> {
  const { isEjectable, listMounts } = await import("../../files.ts");
  if (path.startsWith("/Neighbors/")) {
    const { hostAt } = await import("../../neighbors/internal/service.ts");
    return `It is on your neighbor ${hostAt(path)?.name ?? path.split("/")[2] ?? ""}’s computer.`;
  }
  const volume = listMounts()
    .map((mount) => mount.path)
    .find((mount) => path.startsWith(`${mount}/`) && isEjectable(mount));
  if (volume) return `It is on ${volume.slice(volume.lastIndexOf("/") + 1)}, a disc or drive.`;
  const folder = path.slice(0, path.lastIndexOf("/"));
  return `It is in ${folder || "/"}, and was not written in Scribe on this computer.`;
}

/**
 * Resolves when the script may run, asking the user the first time when it was
 * not written on this computer. Rejects when it may not: quietly when the
 * user has just said so, with a message for a saved Never.
 */
export async function checkScriptMayRun(
  script: { readonly name: string; readonly path: string; readonly source: string },
  ask = askPermission,
): Promise<void> {
  const { name, path, source } = script;
  await noting;
  const hash = await digest(source);
  if (source === "" || [...written().values()].includes(hash)) return;
  const key = scriptRunKey(hash, name);
  const saved = await savedAnswer(hash);
  if (saved === "never")
    throw new PermissionError(
      "You chose never to run this script. Settings ▸ Security changes that.",
    );
  const gate = createPermissionGate({
    load: () => (saved ? { [key]: saved } : {}),
    save: (answers) => {
      const answer = answers[key];
      if (answer === "always" || answer === "never") return setPermission(key, answer);
      return undefined;
    },
    ask: async () => ask("Run Script", "Allow ", name, ` to run? ${await whereabouts(path)}`),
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
