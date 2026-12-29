// The keys the user gave to other programs, which hear them whatever has the
// keyboard (Linux: the portal's global shortcuts). The desktop asks, and
// listens for them; Settings shows them and takes them away. TypeScript only:
// no Wren service.
import { onLocalStorageKeyChange } from "../platform/storage.ts";
import { systemPreference } from "../platform/system-preferences.ts";
import { storage } from "./prefs/app-state.ts";

const KEY = systemPreference("yore.program-shortcuts");

export interface ProgramShortcut {
  /** The program's own name for it. */
  readonly id: string;
  /** What it does, in the program's words. */
  readonly does: string;
  /** A chord ("ctrl+alt+m"); "" when it has none. */
  readonly keys: string;
}

export interface ShortcutProgram {
  /** The program, as the desktop knows it. */
  readonly app: string;
  readonly name: string;
  readonly shortcuts: readonly ProgramShortcut[];
}

const isText = (value: unknown): value is string => typeof value === "string";

function readShortcut(value: unknown): ProgramShortcut | null {
  if (typeof value !== "object" || value === null) return null;
  const { id, does, keys } = value as Record<string, unknown>;
  return isText(id) && isText(does) && isText(keys) ? { id, does, keys } : null;
}

function readProgram(value: unknown): ShortcutProgram | null {
  if (typeof value !== "object" || value === null) return null;
  const { app, name, shortcuts } = value as Record<string, unknown>;
  if (!isText(app) || !isText(name) || !Array.isArray(shortcuts)) return null;
  return { app, name, shortcuts: shortcuts.map(readShortcut).filter((each) => each !== null) };
}

export function shortcutPrograms(): readonly ShortcutProgram[] {
  try {
    const all: unknown = JSON.parse(storage.get(KEY) ?? "[]");
    return Array.isArray(all) ? all.map(readProgram).filter((each) => each !== null) : [];
  } catch {
    return [];
  }
}

/** Sets what a program has; without shortcuts it is forgotten, and asks again
 *  the next time it wants some. */
export function setShortcutProgram(program: ShortcutProgram): void {
  const others = shortcutPrograms().filter(({ app }) => app !== program.app);
  const all = program.shortcuts.length ? [...others, program] : others;
  if (all.length) storage.set(KEY, JSON.stringify(all));
  else storage.remove(KEY);
}

export function onShortcutProgramsChange(fn: () => void): () => void {
  return onLocalStorageKeyChange(KEY, fn);
}
