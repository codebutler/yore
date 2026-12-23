// Whose a project's text is, as its window saves it: what the user wrote here
// runs without a question (sdk/system/scripting.ts noteScriptEdited), and what
// came by another hand does not. Pure.

export interface Provenance {
  /** The text its file holds, as this window last read or wrote it. */
  saved: string;
  /** Something other than an edit made here changed the project since: a
   *  session's peer, a version put back, or a script. */
  changedElsewhere: boolean;
  /** The user's text before scripts changed it, until the user saves by hand. */
  ownText: string | null;
  /** The scripts that changed it since then, by name ("": not known). A run
   *  asks before it starts what they put in. */
  scripts: readonly string[];
}

/** A peer changed it, or a version was put back: no save here answers for that. */
export function changeFromElsewhere(entry: Provenance): void {
  entry.changedElsewhere = true;
  entry.ownText = null;
}

/** `script` is about to change it. Save what the user typed first. */
export function changeByScript(entry: Provenance, script: string): void {
  if (!entry.scripts.includes(script)) entry.scripts = [...entry.scripts, script];
  if (entry.changedElsewhere) return;
  entry.changedElsewhere = true;
  entry.ownText ??= entry.saved;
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
    return { from: ownText, to: body };
  }
  if (body === saved) return null;
  entry.changedElsewhere = false;
  return changedElsewhere ? null : { from: saved, to: body };
}

/** Resolves when the text the project has now may run: one that is `known` to be
 *  the user's may, and any other when `ask` resolves. An answer is about the
 *  text it was asked for, so one that changed meanwhile is asked about again. */
export async function askToRun(
  text: () => string,
  known: (text: string) => Promise<boolean>,
  ask: (text: string) => Promise<void>,
): Promise<void> {
  let asked: string;
  do {
    asked = text();
    if (!(await known(asked))) await ask(asked);
  } while (text() !== asked);
}
