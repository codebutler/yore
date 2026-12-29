/**
 * Files whose names start with a dot, which programs keep for themselves: the
 * file views leave them out until the user asks to see them. A program that
 * lists a folder gets every file.
 */
import { signal, untrack, type Signal } from "../../std/signal.ts";
import { storage } from "../prefs/app-state.ts";

const KEY = "yore.files.showHidden";
let shown: Signal<boolean> | null = null;

/** Whether file views show hidden files; set it with `showHiddenFiles`. */
export function hiddenFilesShown(): Signal<boolean> {
  return (shown ??= signal(storage.getBool(KEY)));
}

export function showHiddenFiles(show: boolean): void {
  storage.setBool(KEY, show);
  hiddenFilesShown().set(show);
}

/** The entries of a folder a file view shows. */
export function shownEntries<T extends { readonly name?: string | null }>(
  entries: readonly T[],
  all = untrack(() => hiddenFilesShown().get()),
): T[] {
  return entries.filter((entry) => all || !entry.name?.startsWith("."));
}
