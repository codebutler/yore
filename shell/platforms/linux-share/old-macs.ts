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
import { realFolder } from "./within.ts";

export interface OldMacsOptions {
  /** What is shared, and with whom (description.ts). */
  readonly file: string;
  readonly renameNew: RenameNew | null;
  readonly trash: XdgTrash;
  notify(text: string): void;
  /** Tests bring their own. */
  readonly spawn?: ServiceDeps["spawn"];
  readonly waitMs?: number;
}

/** How long the server waits for what an earlier run left to be settled. It is
 *  longer than a folder is looked through (kept-files.ts). */
const WAIT_MS = 30_000;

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

  let ended = false;
  let settling: Promise<void> = Promise.resolve();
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
      notify: (text) => {
        options.notify(text);
      },
      // The network goes with the last machine.
      stationLingerMs: 0,
    });
    running = { service, unwatch };
    // First what a save left that a power cut ended: no Mac may write yet. Where
    // that takes long, or a disk does not answer, the folder comes later.
    for (const { path } of folders) unsettled.add(path);
    settling = putBackKept(folders, options, (path) => {
      unsettled.delete(path);
      tell();
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, options.waitMs ?? WAIT_MS);
    });
    void Promise.race([settling, waited]).then(() => {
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
        plugged.add(id);
        start();
        tell();
        return {
          send: (frame) => {
            wire.send(frame);
          },
          unplug() {
            wire.unplug();
            if (plugged.delete(id)) tell();
          },
        };
      },
      async stored() {
        await running?.service.stored();
      },
    },
    async end() {
      ended = true;
      running?.unwatch();
      await running?.service.dispose();
      // The user hears what no Trash took only when all of it is settled.
      await lastWait(settling, "what an earlier run left");
    },
  };
}
