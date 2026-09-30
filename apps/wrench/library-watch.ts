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
  resolveLibraries,
  resolveLibraryPath,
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
    for (const file of files) stops.push(deps.watch(file, () => changed.set(changed.get() + 1)));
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
