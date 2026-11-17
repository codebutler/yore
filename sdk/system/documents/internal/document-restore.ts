// Open a batch of documents and count the windows that actually opened.
// Leaf module (no VFS/DOM) so restoreDrafts' counting is bun-testable.
//
// Every open runs concurrently (restoreDrafts used to fire them without
// awaiting, so a launch never waited on one draft before starting the next)
// and is awaited before the count is returned. An open that rejects, or that
// resolves to exactly `false`, did not produce a window: the app said so. Any
// other result — `undefined` from an app whose open returns nothing — counts
// as opened, which is what every caller assumed before.
import { promiseFrom } from "../../../std/promise.ts";
export async function openEach(
  paths: readonly string[],
  open: (path: string) => unknown,
): Promise<number> {
  const results = await Promise.allSettled(paths.map((path) => promiseFrom(() => open(path))));
  let opened = 0;
  for (const result of results) {
    if (result.status === "rejected") {
      console.warn("[document] open failed:", result.reason);
      continue;
    }
    if (result.value !== false) opened++;
  }
  return opened;
}
