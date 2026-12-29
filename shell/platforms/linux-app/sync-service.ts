// Folder sync as a program of Yore's shows and steers it on Linux, where
// `yore-netd` keeps the folders in step (../linux-netd/sync.ts).
import { dirname } from "node:path";
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { serviceOnBus } from "../../../sdk/platform/native/linux/service-bus.ts";
import {
  registerSyncServiceActions,
  statusProp,
  type PathSyncState,
  type Snapshot,
} from "../../../sdk/system/sync/internal/status.ts";
import { listQuestion } from "../../../sdk/system/sync/internal/stop-words.ts";
import { setSyncWorkerTransport } from "../../../sdk/system/sync/internal/transport.ts";
import type { SyncDevice, SyncOptions, SyncShare } from "../../../sdk/system/sync.ts";
import type { SyncCalls } from "../linux-netd/sync.ts";

export const SYNC_SERVICE = "Sync";

/** What it says of itself. How each file stands is asked for by folder: there
 *  may be very many. */
export type SyncServiceState = Omit<Snapshot, "pathStates">;

/** Of how many folders the files' marks are kept, those looked at last. */
const FOLDERS_KEPT = 12;

type States = Readonly<Record<string, PathSyncState>>;

/** Shows and steers the service of `connection`'s bus until released. */
export function followSync(connection: () => Promise<DBusConnection>): () => void {
  const service = serviceOnBus<SyncServiceState>(connection, SYNC_SERVICE);
  const ask = <Value>(member: keyof SyncCalls, ...args: readonly unknown[]) =>
    service.ask<Value>(member, ...args);
  const kept = new Map<string, States>();

  const show = () => {
    const state = service.read();
    statusProp.set({
      ...(state ?? { enabled: false, transfers: [], shares: [], conflicts: [], devices: [] }),
      pathStates: Object.fromEntries(
        (state ? [...kept.values()] : []).flatMap((states) => Object.entries(states)),
      ),
    });
  };
  const look = (folder: string) => {
    ask<States>("states", folder).then(
      (states) => {
        if (!kept.has(folder)) return;
        if (JSON.stringify(states) === JSON.stringify(kept.get(folder))) return;
        kept.set(folder, states);
        show();
      },
      // It does not run: nothing is marked.
      () => {},
    );
  };
  const unhear = service.subscribe(() => {
    show();
    if (service.read()) for (const folder of kept.keys()) look(folder);
  });
  const pathState = (path: string): PathSyncState => {
    const folder = dirname(path);
    const known = kept.get(folder);
    // Those looked at last are at the end.
    kept.delete(folder);
    kept.set(folder, known ?? {});
    if (!known) {
      look(folder);
      const [first] = kept.keys();
      if (kept.size > FOLDERS_KEPT && first !== undefined) kept.delete(first);
    }
    return known?.[path] ?? "idle";
  };

  const inFolder = ({ localRoot }: SyncOptions = {}) => (localRoot ? { localRoot } : {});
  const releases = [
    setSyncWorkerTransport({
      shares: () => ask<SyncShare[]>("shares"),
      devices: () => ask<SyncDevice[]>("devices"),
      createShare: (name, options) => ask<SyncShare>("createShare", name, inFolder(options)),
      joinShare: (invite, options) => ask<SyncShare>("joinShare", invite, inFolder(options)),
      joinFromDevice: (device, room, options) =>
        ask<SyncShare>("joinFromDevice", device, room, inFolder(options)),
      invite: (id, options) => ask<string>("invite", id, options?.readOnly === true),
      leaveShare: (id) => ask("leaveShare", id),
      setSharePaused: (id, paused) => ask("setSharePaused", id, paused),
      setShareOfflineRelay: (id, on) => ask("setShareOfflineRelay", id, on),
      answer: (id, question, answer) => ask("answer", id, question, answer),
      moveShare: (id, folder) => ask("moveShare", id, folder),
      pathState,
    }),
    registerSyncServiceActions({
      async createShare({ name, localRoot }) {
        const made = await ask<SyncShare>("createShare", name, localRoot ? { localRoot } : {});
        return { inviteUrl: await ask<string>("invite", made.id, false) };
      },
      setSharePaused: (id, paused) => ask("setSharePaused", id, paused),
      setShareOfflineRelay: (id, on) => ask("setShareOfflineRelay", id, on),
      joinFromDevice: (device, room, localRoot) =>
        ask("joinFromDevice", device, room, localRoot ? { localRoot } : {}),
      clearConflicts: () => ask("clearConflicts"),
      answerStop: (id, question, answer) => ask("answer", id, String(question), answer),
      agreeToList: (id, letOut) => ask("answer", id, listQuestion(letOut), "agree"),
    }),
  ];
  return () => {
    unhear();
    for (const release of releases) release();
    service.dispose();
  };
}
