// The other computers on YoreNet and what each offers, as `yore-netd` tells
// the Chooser: their folders, sites, screens and shells, each found by a
// service of its own, put together by the key.
import { join } from "node:path";
import type { ComputersState, FoundComputer } from "../../../sdk/platform/computers.ts";
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { serveOnBus } from "../../../sdk/platform/native/linux/service-bus.ts";
import { acquireRemoteDesktopDirectory } from "../../../sdk/net/remote-desktop-directory.ts";
import type { RemoteHost } from "../../../sdk/net/remote-desktop.ts";
import { on } from "../../../sdk/system/bus.ts";
import { getIdentitySync } from "../../../sdk/system/neighbors/identity.ts";
import * as neighbors from "../../../sdk/system/neighbors/internal/lobby.ts";
import { knownPeople } from "../../../sdk/system/neighbors/internal/strangers.ts";
import { takenFor } from "../../../sdk/system/neighbors/internal/peer-names.ts";
import { access as desktopAccess } from "../../../sdk/system/remote-desktop/internal/config.ts";
import { access as shellAccess } from "../../../sdk/system/shell-server/internal/access.ts";
import * as shells from "../../../sdk/system/shell-server/internal/lobby.ts";
import * as sites from "../../../sdk/system/web/internal/lobby.ts";
import { getLastError, networkState } from "../../../sdk/system/yorenet.ts";
import { UNPROVEN } from "../../../sdk/system/yorenet/internal/peer-proof.ts";
import { COMPUTERS_SERVICE, LOOK_EVERY_MS } from "../linux-app/computers-state.ts";

interface Said {
  readonly pubkey: string;
  readonly name: string;
}
export interface Rosters {
  readonly own: string | null;
  /** The folder of each neighbor that proved its key, by its name here. */
  readonly folders: ReadonlyMap<string, Said>;
  /** Sites say who they are; `name` is empty while only they say so. */
  readonly sites: readonly Said[];
  readonly screens: readonly Said[];
  readonly shells: readonly Said[];
  /** Those that are there and did not prove it, and why. */
  readonly unusable: readonly (Said & { readonly why: string })[];
  /** Whom the user always lets in, and the Buddy List. */
  readonly known: readonly Said[];
}

/** One entry for each key. Only what a proven computer offers is offered. */
export function computersOf(root: string, rosters: Rosters): FoundComputer[] {
  const known = rosters.known.map(({ pubkey, name }) => ({ pubkey, hostname: name }));
  const found = new Map<string, { -readonly [Key in keyof FoundComputer]: FoundComputer[Key] }>();
  const at = ({ pubkey, name }: Said) => {
    let each = found.get(pubkey);
    if (!each) {
      each = {
        id: pubkey,
        name: name || pubkey.slice(0, 12),
        known: known.some((other) => other.pubkey === pubkey),
        poses: takenFor(name, pubkey, known)?.hostname ?? null,
        folder: null,
        web: false,
        screen: false,
        shell: false,
        why: null,
      };
      found.set(pubkey, each);
    }
    return each;
  };
  for (const [folder, said] of rosters.folders) at(said).folder = join(root, folder);
  for (const said of rosters.screens) at(said).screen = true;
  for (const said of rosters.shells) at(said).shell = true;
  for (const said of rosters.sites) if (said.name) at(said).web = true;
  for (const said of rosters.unusable) if (!found.has(said.pubkey)) at(said).why = said.why;
  if (rosters.own) found.delete(rosters.own);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
}

export function startComputersService(
  bus: DBusConnection,
  options: {
    /** Where the neighbors' folders are. */
    readonly root: string;
    readonly folders: () => ReadonlyMap<string, { pubkey: string; hostname: string }>;
  },
): () => void {
  let screens: readonly RemoteHost[] = [];
  let people: readonly Said[] = [];
  let ending: ReturnType<typeof setTimeout> | undefined;
  let looking: { stop(): void } | null = null;

  const read = (): ComputersState => {
    const said = ({ pubkey, hostname }: { pubkey: string; hostname: string }): Said => ({
      pubkey,
      name: hostname,
    });
    return {
      network: networkState.get(),
      error: getLastError()?.message ?? "",
      computers: computersOf(options.root, {
        own: getIdentitySync()?.pubkey ?? null,
        folders: new Map([...options.folders()].map(([name, each]) => [name, said(each)])),
        sites: sites.getRoster().map(said),
        screens: screens.filter((each) => !each.unproven),
        shells: shells.getRoster().map(said),
        unusable: [...neighbors.getUnproven(), ...shells.getUnproven()].map((each) => ({
          ...said(each),
          why: UNPROVEN[each.standing].label,
        })),
        known: [
          ...desktopAccess.state.get().trusted,
          ...shellAccess.state.get().trusted,
          ...people,
        ],
      }),
    };
  };

  const stopLooking = () => {
    clearTimeout(ending);
    looking?.stop();
    looking = null;
    screens = [];
  };
  /** Buzz writes the list, and tells no other process. */
  const lookForPeople = () => {
    knownPeople().then(
      (now) => {
        if (JSON.stringify(now) === JSON.stringify(people)) return;
        people = now;
        served.changed();
      },
      (error: unknown) => {
        console.warn("[yore-netd] no buddy list:", error);
      },
    );
  };
  /** Whose screen can be seen is asked only while somebody wants to know. */
  const look = () => {
    lookForPeople();
    clearTimeout(ending);
    ending = setTimeout(stopLooking, 2.5 * LOOK_EVERY_MS);
    if (looking || networkState.get() !== "online") return;
    let release = () => {};
    let isOver = false;
    const mine = {
      stop() {
        isOver = true;
        release();
      },
    };
    looking = mine;
    acquireRemoteDesktopDirectory().then(
      (lease) => {
        if (isOver) {
          lease.release();
          return;
        }
        const unhear = lease.directory.onHosts((hosts) => {
          screens = hosts;
          served.changed();
        });
        release = () => {
          unhear();
          lease.release();
        };
      },
      (error: unknown) => {
        if (looking === mine) looking = null;
        console.warn("[yore-netd] nobody looks for screens:", error);
      },
    );
  };
  const served = serveOnBus(bus, COMPUTERS_SERVICE, { read, calls: { look } });
  const quiet = [
    on(neighbors.TOPIC_ROSTER_CHANGED, served.changed),
    on(sites.TOPIC_ROSTER_CHANGED, served.changed),
    on(shells.TOPIC_ROSTER_CHANGED, served.changed),
    desktopAccess.state.on(served.changed),
    shellAccess.state.on(served.changed),
    networkState.on((state) => {
      // Its room is gone with the connection; the next look joins it again.
      if (state !== "online") stopLooking();
      served.changed();
    }),
  ];
  return () => {
    for (const stop of quiet) stop();
    stopLooking();
    served.stop();
  };
}
