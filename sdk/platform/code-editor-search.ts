// Search commands that arrive before the CodeMirror handle exists. Mount
// replays the queue after focus, so Find opens the panel instead of being
// dropped on a zero-size host.

export type PendingSearch = "open-search" | "find-next" | "find-previous";

export interface SearchActions {
  openSearch(): void;
  findNext(): void;
  findPrevious(): void;
}

export function runSearch(handle: SearchActions, type: PendingSearch): void {
  if (type === "open-search") handle.openSearch();
  else if (type === "find-next") handle.findNext();
  else handle.findPrevious();
}

/** Run the command when the editor is mounted; otherwise remember it. */
export function deliverSearch(
  handle: SearchActions | null,
  type: PendingSearch,
  queue: PendingSearch[],
): void {
  if (handle) runSearch(handle, type);
  else queue.push(type);
}
