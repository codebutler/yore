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
import { NOTHING_SHARED, readDescription, type SharedFolder } from "./description.ts";
import { putBackKept } from "./kept-files.ts";
import { macFiles } from "./mac-files.ts";
import { waitInSight, type QuitWait, type QuitWaitTimes } from "./quit-wait.ts";
import { realFolder } from "./within.ts";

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
  /** Those in which what an earlier run left is not settled yet. */
  const unsettled = new Set<string>();
  /** Those the Macs are given: no other is in them that is not settled, for all
   *  of it could be reached there. */
  const given = () =>
    folders.filter(
      ({ path }) => ![...unsettled].some((each) => each === path || each.startsWith(`${path}/`)),
    );
  /** A station that never had a folder to give need not be there. */
  let wasOn = false;
  const read = () => {
    said = readDescription(options.file);
    folders = said.machines ? said.folders.map(realFolder).filter((each) => each !== null) : [];
    wasOn ||= folders.length > 0;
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
    read();
    const unwatch = watchFile(options.file, () => {
      read();
      tell();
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
          folders: given().map(({ path }) => path),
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
    // First what a save left that a power cut ended: no Mac may write yet. Where
    // that takes long, or a disk does not answer, the folder comes later.
    for (const { path } of folders) unsettled.add(path);
    const settled = putBackKept(folders, options, (path) => {
      unsettled.delete(path);
      tell();
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, options.waitMs ?? WAIT_MS);
    });
    void Promise.race([settled, waited]).then(() => {
      clearTimeout(timer);
      if (ended) return;
      if (unsettled.size)
        console.warn(`[old-macs] not given to Macs yet: ${[...unsettled].join(", ")}`);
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
    },
  };
}
