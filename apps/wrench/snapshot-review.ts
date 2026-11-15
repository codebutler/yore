import { promiseFrom } from "../../sdk/std/promise.ts";
// Picture snapshots as Wrench keeps them: each one is the project resource
// `snapshots/<name>.png`, saved with the project (a resource edit keeps no
// undo step, as Add Resource keeps none). `projectSnapshots` is the store a
// test run reads and writes; `snapshotReview` is what the Tests panel's
// review does with a new or different snapshot — Accept keeps the picture
// the test drew, Reject throws it away — over the store and the Tests
// model. Headless: no widgets.

import {
  SNAPSHOT_PREFIX,
  projectResource,
  snapshotResourceName,
} from "../../sdk/wren/runtime/project-model.ts";
import type { SnapshotStore } from "../../sdk/wren/runtime/testing/snapshots.ts";
import type { ProjectStore } from "./project-store.ts";
import type { TestsModel } from "./tests-model.ts";

type ResourceStore = Pick<
  ProjectStore,
  "snapshot" | "addResource" | "setResource" | "removeResource"
>;

/** The run's snapshot store over the project's resources: read live (a
 *  second snapshot of a name in one run sees the first's write), and a new
 *  one added as a resource. A refusal (a read-only peer) fails the test
 *  with its reason. */
export function projectSnapshots(store: ResourceStore): SnapshotStore {
  return {
    read: (name) =>
      promiseFrom(() => projectResource(store.snapshot(), snapshotResourceName(name))),
    write(name, png) {
      return promiseFrom(() => {
        const refused = store.addResource(snapshotResourceName(name), png);
        if (refused) throw new Error(refused);
      });
    },
  };
}

/** A project's resources as the Explorer groups them: the program's own,
 *  and its tests' snapshots apart, each by the name a test gave it
 *  (`snapshots/empty board.png` → `empty board`). */
export function groupResources(resources: readonly { readonly name: string }[]): {
  readonly program: readonly string[];
  readonly snapshots: readonly { readonly resource: string; readonly name: string }[];
} {
  const program: string[] = [];
  const snapshots: { resource: string; name: string }[] = [];
  for (const { name } of resources)
    if (name.startsWith(SNAPSHOT_PREFIX))
      snapshots.push({
        resource: name,
        name: name.slice(SNAPSHOT_PREFIX.length).replace(/\.png$/, ""),
      });
    else program.push(name);
  return { program, snapshots };
}

/** The Tests panel's review of snapshots. Each returns null, or why the
 *  project would not take the change (the row is left as it was). */
export interface SnapshotReview {
  /** Keep the picture the test drew as the snapshot: a different one is
   *  stored over the old; a new one is already stored. The row passes
   *  once nothing different is left in it. */
  accept(rowId: string, name: string): string | null;
  /** Throw the picture away: a new snapshot's resource is removed (the
   *  next run makes it again) and its test fails; a different one leaves
   *  the stored picture. */
  reject(rowId: string, name: string): string | null;
  /** Accept every snapshot the latest run left for review (not those an
   *  earlier run left on rows a filtered rerun did not touch); the reasons
   *  any refused. */
  acceptAll(): string[];
}

export function snapshotReview(store: ResourceStore, tests: TestsModel): SnapshotReview {
  const entryOf = (rowId: string, name: string) =>
    tests.waitingSnapshots.get().find((w) => w.rowId === rowId && w.entry.name === name)?.entry;
  const accept = (rowId: string, name: string): string | null => {
    const entry = entryOf(rowId, name);
    if (!entry) return null;
    if (entry.status === "different") {
      const resource = snapshotResourceName(name);
      // Removed since the run: stored afresh.
      const refused = projectResource(store.snapshot(), resource)
        ? store.setResource(resource, entry.actual.png)
        : store.addResource(resource, entry.actual.png);
      if (refused) return refused;
    }
    tests.acceptSnapshot(rowId, name);
    return null;
  };
  return {
    accept,
    reject(rowId, name) {
      const entry = entryOf(rowId, name);
      if (!entry) return null;
      if (entry.status === "new") {
        const refused = store.removeResource(snapshotResourceName(name));
        if (refused) return refused;
      }
      tests.rejectSnapshot(rowId, name);
      return null;
    },
    acceptAll() {
      const refusals: string[] = [];
      for (const { rowId, entry } of tests.runSnapshots.get()) {
        const refused = accept(rowId, entry.name);
        if (refused) refusals.push(refused);
      }
      return refusals;
    },
  };
}
