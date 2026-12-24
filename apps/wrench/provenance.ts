// Whose a project's text is, as its window saves it: what the user wrote here
// runs without a question (sdk/system/scripting.ts noteScriptEdited), and what
// came by another hand does not. Pure.

import { snapshotLibraries } from "../../sdk/wren/runtime/libraries.ts";
import type { ProjectDoc } from "../../sdk/wren/runtime/project-model.ts";

export interface Provenance {
  /** The text its file holds, as this window last read or wrote it. */
  saved: string;
  /** Something other than an edit made here changed the project since: a
   *  session's peer, a version put back, or a script. */
  changedElsewhere: boolean;
  /** The user's text before scripts changed it, until the user saves by hand. */
  ownText: string | null;
  /** The scripts that changed it since then, by name ("": not known), for the
   *  question. */
  scripts: readonly string[];
  /** Something other than an edit made here changed it since it last started:
   *  a running program does not get that without a question. Whether a start
   *  asks follows from the text alone. */
  unasked: boolean;
  /** The code a running program may take, by form and module: as it was when
   *  there was last nothing to ask about. */
  allowedCode: ReadonlyMap<string, string>;
  /** The user said yes to it in this window, and only they changed it since:
   *  a start, its tests and the designer's previews need no other yes. */
  agreed: boolean;
  /** The texts of libraries the user said yes to in this window. */
  agreedLibraries: ReadonlySet<string>;
}

/** A peer changed it, or a version was put back: no save here answers for that. */
export function changeFromElsewhere(entry: Provenance): void {
  entry.changedElsewhere = true;
  entry.unasked = true;
  entry.agreed = false;
  entry.ownText = null;
}

/** `script` is about to change it. Save what the user typed first. */
export function changeByScript(entry: Provenance, script: string): void {
  if (!entry.scripts.includes(script)) entry.scripts = [...entry.scripts, script];
  // A peer's change that was not asked about yet is in the saved text.
  const own = !entry.unasked && !entry.changedElsewhere;
  entry.unasked = true;
  entry.agreed = false;
  entry.changedElsewhere = true;
  if (own) entry.ownText ??= entry.saved;
}

/** `edit`, by which `script` changes the project whose text is `now`. One that
 *  leaves the text as it was (an argument it does not take) is no change. */
export function editByScript<T>(
  entry: Provenance,
  script: string,
  now: () => string,
  edit: () => T,
): T {
  const before = now();
  const { changedElsewhere, unasked, agreed, ownText, scripts } = entry;
  // Said first: what the edit sets going already finds it.
  changeByScript(entry, script);
  try {
    return edit();
  } finally {
    if (now() === before)
      Object.assign(entry, { changedElsewhere, unasked, agreed, ownText, scripts });
  }
}

/** The code a running program may take. It takes it when it next goes quiet,
 *  so what a script or a peer puts in until then is not in it. `now`: as the
 *  editors have it. */
export function takeCode(
  entry: Provenance,
  now: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  if (!entry.unasked) entry.allowedCode = now;
  return entry.allowedCode;
}

/** The project is saved as `body`: the edit to note as made here, or null.
 *  `byHand`: the user chose Save, and so takes what scripts put in. */
export function noteSave(
  entry: Provenance,
  body: string,
  byHand: boolean,
): { from: string; to: string } | null {
  const { saved, changedElsewhere, ownText } = entry;
  entry.saved = body;
  if (byHand) entry.scripts = [];
  if (byHand && ownText !== null) {
    entry.ownText = null;
    entry.changedElsewhere = false;
    entry.unasked = false;
    return { from: ownText, to: body };
  }
  if (body === saved) return null;
  entry.changedElsewhere = false;
  // While the user's own text is kept, only their Save is noted: a file has one
  // note, and one from a script's text would make the project somebody else's.
  return changedElsewhere || ownText !== null ? null : { from: saved, to: body };
}

/** What a run is made of: the project, and the text of each library file it
 *  imports, as they were when the user was asked. The run reads nothing else. */
export interface RunText {
  readonly text: string;
  readonly project: ProjectDoc;
  /** By path; null for a file that is not there. */
  readonly files: Readonly<Record<string, string | null>>;
  /** The libraries among them that did not come with Yore, by path. */
  readonly imported: Readonly<Record<string, string>>;
}

/** The user said yes to all of `run`. `now`: the project's text as it is. */
export function agreeTo(entry: Provenance, run: RunText, now: string): void {
  entry.agreedLibraries = new Set([...entry.agreedLibraries, ...Object.values(run.imported)]);
  // What changed since the question has not been asked about.
  if (now !== run.text) return;
  entry.agreed = true;
  entry.unasked = false;
}

/** The text whose standing the project has without a save: the one in its file
 *  while only the user has edited it since, as noteSave has it. */
export function standsFor(entry: Provenance, now: string): string {
  return entry.changedElsewhere ? now : entry.saved || now;
}

/** Reads what the project is made of now. */
export async function readRunText(
  now: { readonly text: string; readonly project: ProjectDoc; readonly path: string },
  read: (path: string) => Promise<string | null>,
  /** Whether a library is known with the project, or came with Yore. */
  known: (path: string, text: string) => Promise<boolean>,
): Promise<RunText> {
  const files: Record<string, string | null> = {};
  const { texts } = await snapshotLibraries(
    now.project,
    now.path,
    async (path) => (files[path] = await read(path)),
  );
  const imported: Record<string, string> = {};
  for (const [path, text] of Object.entries(texts))
    if (!(await known(path, text))) imported[path] = text;
  return { text: now.text, project: now.project, files, imported };
}

/** Resolves when all of it may run: `ask` settles for the project (null) and
 *  for each library that is not `known` to be the user's. */
export async function askToRun(
  run: RunText,
  known: (path: string | null, text: string) => Promise<boolean>,
  ask: (path: string | null, text: string) => Promise<void>,
): Promise<void> {
  for (const [path, text] of [[null, run.text] as const, ...Object.entries(run.imported)])
    if (!(await known(path, text))) await ask(path, text);
}

/** What may run with nobody asked, for what starts by itself, or null. Looked
 *  at again when the project, or whose it is, changed meanwhile. */
export async function readUnasked(
  entry: Provenance,
  now: () => string,
  read: () => Promise<RunText>,
  known: (path: string | null, text: string) => Promise<boolean>,
): Promise<RunText | null> {
  for (;;) {
    const { agreed } = entry;
    const standing = standsFor(entry, now());
    const run = await read();
    let may = await known(null, standing);
    for (const [path, text] of Object.entries(run.imported)) may &&= await known(path, text);
    const text = now();
    if (text === run.text && agreed === entry.agreed && standsFor(entry, text) === standing)
      return may ? run : null;
  }
}
