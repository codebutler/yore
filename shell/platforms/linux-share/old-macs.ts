// The shared folders for old Macs, whose own file sharing is AppleShare over
// AppleTalk: a station of Yore's own on the machines' network, with a port there
// as a small Mac has (Machines ▸ Basilisk II).
//
// It is in the app that runs the Macs, in a thread of its own, from the first
// one that comes until the last one goes, while the folders are shared with
// machines. So it takes no service and no rights, and no computer but these
// Macs can reach it.
import { watchFile } from "../../../sdk/platform/native/linux/folder-sharing.ts";
import type { XdgTrash } from "../../../sdk/platform/native/linux/trash.ts";
import type { MachineHost } from "../../../sdk/platform/machine-host.ts";
import type { RenameNew } from "../../../sdk/platform/native/real-file-move.ts";
import { createStationClient } from "../../../sdk/system/appletalk/internal/client.ts";
import {
  AppleTalkService,
  type ServiceDeps,
} from "../../../sdk/system/appletalk/internal/service.ts";
import { lastWait } from "../linux-app/last-wait.ts";
import { NOTHING_SHARED, readDescription, type SharedFolder } from "./description.ts";
import { putBackKept } from "./kept-files.ts";
import { macFiles } from "./mac-files.ts";
import { waitInSight, type QuitWait, type QuitWaitTimes } from "./quit-wait.ts";
import { RealFolders } from "./within.ts";

export interface OldMacsOptions {
  /** What is shared, and with whom (description.ts). */
  readonly file: string;
  readonly renameNew: RenameNew | null;
  readonly trash: XdgTrash;
  notify(text: string, title?: string): void;
  /** The app that runs the Macs. */
  readonly app: {
    /** Keeps it running without a window, until the answer is called. */
    stay(): () => void;
    hasWindow(): boolean;
    /** Opens the window that says what is still being stored. */
    readonly show: QuitWait["show"];
    /** Tells the desktop what is being stored after the last Mac has gone. */
    readonly tell?: QuitWait["tell"];
    readonly isSessionEnding?: QuitWait["isSessionEnding"];
  };
  /** Tests bring their own. */
  readonly spawn?: ServiceDeps["spawn"];
  readonly waitMs?: number;
  readonly quitTimes?: Partial<QuitWaitTimes>;
}

/** How long the server waits for what an earlier run left to be settled. It is
 *  longer than a folder is looked through (kept-files.ts). */
const WAIT_MS = 30_000;
/** How long the end waits when no window can say why: the app was made to end. */
const UNSEEN_MS = 5000;

/** `host`, with the shared folders in the Chooser of each Mac plugged in. */
export function withOldMacs(
  host: MachineHost,
  options: OldMacsOptions,
): { readonly host: MachineHost; end(): Promise<void> } {
  const plugged = new Set<string>();
  const changed = new Set<() => void>();
  const tell = () => {
    for (const hear of changed) hear();
  };
  const follow = (hear: () => void) => {
    changed.add(hear);
    return () => changed.delete(hear);
  };

  let said = NOTHING_SHARED;
  let folders: readonly SharedFolder[] = [];
  /** Whether what an earlier run left in a folder is settled. That is seen to
   *  once, when the folder is found: its disk may answer late, or never. */
  const settled = new Map<string, boolean>();
  const settling: Promise<void>[] = [];
  /** The folders no Mac may write in yet. */
  const open = () => [
    ...said.folders.map(({ path }) => path).filter((path) => places.isAwaited(path)),
    ...folders.map(({ path }) => path).filter((path) => settled.get(path) === false),
  ];
  /** Those the Macs are given: no other is in them that is open, for all of it
   *  could be reached there. (One they have is not taken away for that.) */
  let given: readonly SharedFolder[] = [];
  /** A station that never had a folder to give need not be there. */
  let wasOn = false;
  const update = () => {
    // (A disk may answer after the end.)
    if (ended) return;
    folders = said.machines ? places.of(said.folders) : [];
    wasOn ||= folders.length > 0;
    const found = folders.filter(({ path }) => !settled.has(path));
    for (const { path } of found) settled.set(path, false);
    if (found.length) {
      const all = said.folders.map((folder) => places.of([folder])[0] ?? folder);
      const done = (path: string) => {
        settled.set(path, true);
        update();
      };
      settling.push(putBackKept(found, options, done, undefined, all));
    }
    const closed = open();
    const before = new Set(given.map(({ path }) => path));
    given = folders.filter(
      ({ path }) =>
        before.has(path) || !closed.some((each) => each === path || each.startsWith(`${path}/`)),
    );
    tell();
  };
  const places = new RealFolders(update);
  /** Resolves when the disk of each folder has said where it is. */
  const read = (): Promise<void> => {
    said = readDescription(options.file);
    const looked = places.look(said.machines ? said.folders.map(({ path }) => path) : []);
    update();
    return looked;
  };

  /** Lets the app go. It stays from the first Mac on until all is stored that the
   *  Macs wrote, or the end of its last window would be its own. */
  let leave: (() => void) | null = null;
  let isQuitting = false;
  let storing: Promise<void> | null = null;
  /** Goes up with each Mac that is the last one to go. */
  let ends = 0;
  const wait = (service: AppleTalkService): Promise<void> =>
    waitInSight(
      {
        done: service.settled(),
        saving: () => service.saving,
        giveUp: () => {
          service.giveUp();
        },
        // (Another Mac may have been started meanwhile.)
        isAwaited: () => isQuitting || (!plugged.size && !options.app.hasWindow()),
        show: options.app.show,
        tell: options.app.tell,
        isSessionEnding: options.app.isSessionEnding,
      },
      options.quitTimes,
    );
  /** After the last Mac. (The station stops by itself then.) */
  const store = async (service: AppleTalkService): Promise<void> => {
    let seen: number;
    do {
      seen = ends;
      // (Without its window the app still ends once all is stored.)
      await wait(service).catch(async (error: unknown) => {
        console.error("[old-macs]", error);
        await service.settled();
      });
      // Another Mac may have come, written and gone meanwhile.
    } while (seen !== ends);
    storing = null;
    if (plugged.size) return;
    leave?.();
    leave = null;
  };

  let ended = false;
  let running: { readonly service: AppleTalkService; unwatch(): void } | null = null;
  function start(): void {
    if (running) return;
    // First what a save left that a power cut ended: no Mac may write yet. Where
    // that takes long, or a disk does not answer, the folder comes later.
    const ready = read().then(() => Promise.all(settling));
    const unwatch = watchFile(options.file, () => {
      void read();
    });
    const service = new AppleTalkService({
      lan: {
        state: () => ({ enabled: wasOn, guests: plugged.size, ports: [...plugged] }),
        onChange: follow,
        async attach({ readable, writable }, address) {
          const writer = writable.getWriter();
          const wire = await host.plug("appleshare", address, (frame) => {
            writer.write(frame).catch(() => {});
          });
          const ended = new AbortController();
          readable
            .pipeTo(
              new WritableStream({
                write(frame) {
                  wire.send(frame);
                },
              }),
              { signal: ended.signal },
            )
            .catch(() => {});
          return {
            detach() {
              ended.abort();
              wire.unplug();
            },
          };
        },
      },
      sharing: {
        state: () => ({
          on: said.machines,
          folders: given.map(({ path }) => path),
          home: "",
          name: said.computer,
        }),
        onChange: follow,
      },
      vfs: macFiles({
        shares: () => folders,
        renameNew: options.renameNew,
        trash: options.trash,
        notify: (text) => {
          options.notify(text);
        },
      }),
      spawn: options.spawn ?? createStationClient,
      setStatus: () => {},
      notify: (text, title) => {
        options.notify(text, title);
      },
      // The network goes with the last machine.
      stationLingerMs: 0,
    });
    running = { service, unwatch };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, options.waitMs ?? WAIT_MS);
    });
    void Promise.race([ready, waited]).then(() => {
      clearTimeout(timer);
      if (ended) return;
      const late = open();
      if (late.length) console.warn(`[old-macs] not given to Macs yet: ${late.join(", ")}`);
      service.start();
    });
  }

  return {
    host: {
      ...host,
      async plug(id, address, heard) {
        const wire = await host.plug(id, address, heard);
        try {
          start();
        } catch (error) {
          // The Mac has no network then, and nobody unplugs it.
          wire.unplug();
          throw error;
        }
        plugged.add(id);
        leave ??= options.app.stay();
        tell();
        return {
          send: (frame) => {
            wire.send(frame);
          },
          unplug() {
            wire.unplug();
            if (!plugged.delete(id)) return;
            tell();
            if (plugged.size || !running) return;
            ends++;
            storing ??= store(running.service);
          },
        };
      },
      async stored() {
        await running?.service.stored();
      },
      async quitting() {
        isQuitting = true;
        // (A Mac that could not be turned off has nothing more to say.)
        if (!plugged.size) await storing;
      },
    },
    async end() {
      ended = true;
      if (!running) return;
      const { service, unwatch } = running;
      unwatch();
      const limit = setTimeout(() => {
        service.giveUp();
      }, options.quitTimes?.quietMs ?? UNSEEN_MS);
      await service.dispose();
      clearTimeout(limit);
      // The user hears what no Trash took only when all of it is settled.
      await lastWait(Promise.all(settling), "what an earlier run left");
    },
  };
}
