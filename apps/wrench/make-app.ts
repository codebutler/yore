// What Make App installs: the project as it is once the dialog has closed, with
// the choices made there. The project can change while the dialog is open and
// while the files it needs are read (a partner in a session, a sync, a
// script), so everything is made of one state of it. Pure.

import type { AppEntry, ProjectDoc } from "../../sdk/wren/runtime/project-model.ts";
import type { MakeAppChoice } from "./make-app-view.ts";

/** The project at one moment: the text its file holds, and what it says. */
export interface ProjectState {
  readonly text: string;
  readonly project: ProjectDoc;
}

/** How often the project may change under Make App before it gives up. */
const TRIES = 10;

/**
 * Saves the project, prepares from what was saved, and hands both to `take`
 * once the project still says that: in the step that looked, so nothing comes
 * in between. A project that changed meanwhile is saved and prepared again.
 */
export async function takeOneState<T>(steps: {
  save(): Promise<unknown> | undefined;
  /** The project now; null when its file does not hold it yet. */
  read(): ProjectState | null;
  prepare(state: ProjectState): Promise<T>;
  take(state: ProjectState, prepared: T): void;
}): Promise<{ state: ProjectState; prepared: T }> {
  for (let tries = 0; tries < TRIES; tries++) {
    await steps.save();
    const state = steps.read();
    if (!state) continue;
    const prepared = await steps.prepare(state);
    if (steps.read()?.text !== state.text) continue;
    steps.take(state, prepared);
    return { state, prepared };
  }
  throw new Error("The project keeps changing. Try again when nobody else is changing it.");
}

/** The project as it is installed: named and entered as `choice` says. */
export function packagedProject(
  project: ProjectDoc,
  choice: MakeAppChoice,
  opts: {
    /** What the dialog called the chosen target; undefined when it had none. */
    readonly targetLabel: string | undefined;
    /** Whether an app of this id is there already that is not this project's. */
    readonly taken: (id: string) => boolean;
  },
): { packaged: ProjectDoc; id: string; category: string } {
  const { app } = project.project;
  const selected = app.entries.find((item) => item.id === choice.target);
  if (!selected && opts.targetLabel !== undefined)
    throw new Error(
      `“${opts.targetLabel}” is no longer in the project. Choose Make App again to pick another target.`,
    );
  let id = selected?.id;
  if (!id || opts.taken(id)) {
    const stem =
      choice.name
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "app";
    id = stem;
    for (let suffix = 2; opts.taken(id); suffix++) id = `${stem}-${String(suffix)}`;
  }
  const kind = selected?.kind ?? app.kind;
  if (kind === "terminal")
    throw new Error("Terminal projects cannot be installed as a window app yet.");
  const category = selected?.category ?? (kind === "app" ? "app" : kind);
  const startup = selected?.startup ?? project.project.startup;
  const entry: AppEntry = {
    id,
    label: choice.name,
    kind,
    category,
    startup,
    ...(choice.startMenu ? {} : { startMenu: false }),
  };
  const others = app.entries.filter((item) => item.id !== selected?.id);
  for (const other of others)
    if (opts.taken(other.id))
      throw new Error(`Entry ${other.id} already belongs to another installed app.`);
  const packaged: ProjectDoc = {
    ...project,
    project: {
      ...project.project,
      name: choice.name,
      icon: choice.icon === "wrench" ? "" : choice.icon,
      defaultTarget: id,
      startup,
      app: { ...app, kind, entries: [...others, entry] },
    },
  };
  return { packaged, id, category };
}
