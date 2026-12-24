// For whom work is done that starts later.
//
// A widget is given a file's path in one call and may read the file in another:
// when it joins a window, or once the user opens the tab it is on. The file
// system asks then for which program, and that is the one that gave the path,
// not whoever opened the tab. The toolkit cannot ask for it
// (sdk/system/program/internal/calling.ts knows), so it is provided here.

/** Runs a call for whoever was at work when it was taken. */
export type WorkOrigin = <T>(call: () => T) => T;

let take: (() => WorkOrigin) | null = null;

/** Who the work under way is done for, to do a part of it later. */
export function keepOrigin(): WorkOrigin {
  return take ? take() : (call) => call();
}

export function provideWorkOrigin(next: () => WorkOrigin): () => void {
  take = next;
  return () => {
    if (take === next) take = null;
  };
}
