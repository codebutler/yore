// The libraries a project imports, kept current for the editor (F12.2).
// Headless: the file reads and change watches are injected.
//
// The run resolves its libraries once, when it starts (runtime.ts). The editor
// needs them all the time — completion, hover and Go to Definition reach a
// library's classes, and a problem with an import is marked on its line — so
// this resolves them again whenever the project's library imports change, or
// a library file changes (another Wrench window saving it). The newest
// resolution wins; an older one still reading is dropped.

import { computed, effect, signal, untrack, type ReadSignal } from "../../sdk/std/signal.ts";
import {
  libraryImports,
  parseLibrary,
  resolveLibraries,
  resolveLibraryPath,
  type Library,
  type LibraryReader,
  type ResolvedLibraries,
} from "../../sdk/wren/runtime/libraries.ts";
import type { ProjectDoc } from "../../sdk/wren/runtime/project-model.ts";

export interface LibraryWatchDeps {
  readonly project: ReadSignal<ProjectDoc>;
  /** The project's own file: relative imports resolve against it. */
  readonly path: ReadSignal<string>;
  readonly read: LibraryReader;
  /** Call `changed` when the file at `path` changes; returns the stop. */
  readonly watch: (path: string, changed: () => void) => () => void;
  /** How long the imports must be still before they are read again. */
  readonly delayMs?: number;
}

export interface LibraryWatch {
  /** The latest resolution; null before the first. */
  readonly resolved: ReadSignal<ResolvedLibraries | null>;
  readonly dispose: () => void;
}

const DEFAULT_DELAY_MS = 300;

/** What the project's library imports are, as one comparable string: the
 *  file each names and the names it imports. Typing anywhere else leaves it
 *  unchanged, so nothing is read again. */
export function libraryImportKey(project: ProjectDoc, path: string): string {
  const parts: string[] = [];
  for (const code of [
    ...project.forms.map((f) => f.doc.code),
    ...project.modules.map((m) => m.code),
  ])
    for (const imp of libraryImports(code))
      parts.push(`${resolveLibraryPath(path, imp.name)} ${imp.names.join(",")}`);
  return parts.sort().join("\n");
}

/** Follow the libraries `project` imports until `dispose`. */
export function watchLibraries(deps: LibraryWatchDeps): LibraryWatch {
  const resolved = signal<ResolvedLibraries | null>(null);
  const changed = signal(0);
  const key = computed(() => libraryImportKey(deps.project.get(), deps.path.get()));
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stops: (() => void)[] = [];
  let disposed = false;

  const unwatch = () => {
    for (const stop of stops) stop();
    stops = [];
  };
  async function resolve(mine: number): Promise<void> {
    const project = untrack(() => deps.project.get());
    const path = untrack(() => deps.path.get());
    const result = await resolveLibraries(project, path, deps.read);
    if (disposed || mine !== generation) return;
    // Watch every file an import named, found or not: a missing library
    // that appears, or one saved in another window, is read again.
    const files = new Set(result.libraries.keys());
    for (const line of untrack(() => key.get()).split("\n"))
      if (line) files.add(line.slice(0, line.indexOf(" ")));
    unwatch();
    for (const file of files)
      stops.push(
        deps.watch(file, () => {
          changed.set(changed.get() + 1);
        }),
      );
    resolved.set(result);
  }

  const stopEffect = effect(() => {
    key.get();
    changed.get();
    const mine = ++generation;
    if (timer) clearTimeout(timer);
    // The first resolution goes at once; later ones wait for typing to rest.
    const first = untrack(() => resolved.get()) === null;
    const delay = first ? 0 : (deps.delayMs ?? DEFAULT_DELAY_MS);
    timer = setTimeout(() => {
      timer = null;
      void resolve(mine);
    }, delay);
  });

  return {
    resolved,
    dispose() {
      disposed = true;
      stopEffect();
      if (timer) clearTimeout(timer);
      unwatch();
    },
  };
}

// ── Controls packs (F15.5) ──────────────────────────────────────────────
// Every `.wrench` file in the Controls folder is a library whose
// UserControls the Toolbox offers to every project, imported or not; placing
// one adds its import (packImport). The folder is read again whenever
// anything in it changes.

/** Where the Controls packs are. */
export { SAMPLE_CONTROLS as CONTROLS_FOLDER } from "./sample-catalog.ts";

export interface ControlPacksDeps {
  /** The `.wrench` files in the folder, as paths ([] when there is none). */
  readonly list: () => Promise<readonly string[]>;
  readonly read: LibraryReader;
  /** Call `changed` when anything in the folder changes; returns the stop. */
  readonly watch: (changed: () => void) => () => void;
  readonly delayMs?: number;
}

export interface ControlPacks {
  /** The packs that have UserControls, by file name; [] before the first
   *  read. A file that is not a project is left out. */
  readonly packs: ReadSignal<readonly Library[]>;
  readonly dispose: () => void;
}

/** Follow the Controls folder until `dispose`. */
export function watchControlPacks(deps: ControlPacksDeps): ControlPacks {
  const packs = signal<readonly Library[]>([]);
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  async function load(mine: number): Promise<void> {
    const out: Library[] = [];
    for (const path of [...(await deps.list())].sort()) {
      const text = await deps.read(path);
      const lib = text === null ? null : parseLibrary(path, text);
      if (lib && !("error" in lib) && lib.controls.length) out.push(lib);
    }
    if (!disposed && mine === generation) packs.set(out);
  }
  const reload = () => {
    const mine = ++generation;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void load(mine);
    }, deps.delayMs ?? DEFAULT_DELAY_MS);
  };
  void load(++generation);
  const stop = deps.watch(reload);
  return {
    packs,
    dispose() {
      disposed = true;
      if (timer) clearTimeout(timer);
      stop();
    },
  };
}

/**
 * The import placing a `type` control on form `formId` needs (F15.5): its
 * library's path and the name to add, or null when it needs none — a
 * Toolbox control, the project's own UserControl, or one from a library the
 * form's code already imports for it. A library some other unit imports gets
 * no new line, unless this form's code imports it too, without the name.
 */
export function packImport(
  project: ProjectDoc,
  path: string,
  formId: string,
  type: string,
  libraries: readonly Library[],
): { path: string; name: string } | null {
  if (project.userControls.some((u) => u.doc.form.name === type)) return null;
  const lib = libraries.find((l) => l.controls.some((u) => u.doc.form.name === type));
  if (!lib) return null;
  let imported = false;
  for (const unit of [...project.forms, ...project.userControls]) {
    for (const imp of libraryImports(unit.doc.code)) {
      if (resolveLibraryPath(path, imp.name) !== lib.path) continue;
      if (unit.id === formId)
        return imp.names.includes(type) ? null : { path: lib.path, name: type };
      imported = true;
    }
  }
  for (const m of project.modules)
    if (libraryImports(m.code).some((imp) => resolveLibraryPath(path, imp.name) === lib.path))
      imported = true;
  return imported ? null : { path: lib.path, name: type };
}
