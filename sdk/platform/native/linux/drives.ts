// Removable drives and disc images, as UDisks2 keeps them.
import { execFile } from "node:child_process";
import {
  driveGone,
  driveLeaving,
  driveStays,
  type DriveHost,
  type MountedDrive,
} from "../../drives.ts";
import { DBusError, type DBusConnection } from "./dbus/connection.ts";
import { followObjects, list, number, text, type ManagedObjects } from "./dbus/objects.ts";
import type { DBusValue } from "./dbus/wire.ts";

const UD = "org.freedesktop.UDisks2";
const BLOCK = `${UD}.Block`;
const FILES = `${UD}.Filesystem`;
const LOOP = `${UD}.Loop`;
const NONE = "/";
const IMAGE_TIMEOUT_MS = 15_000;
/** An administrator may have to type a password first. */
const ASKED_TIMEOUT_MS = 180_000;
/** How often, and after how long, a drive in use is asked for again: the other
 *  programs of Yore's let go of its files meanwhile. */
const BUSY = { tries: 5, waitMs: 200 };
/** What says on the session's bus that a drive is about to be ejected, and then
 *  that it is gone, or stays after all. */
const DRIVES = { path: "/computer/yore/Drives", interface: "computer.yore.Drives" };
const SAID = { Leaving: driveLeaving, Stays: driveStays, Gone: driveGone };
const isSaid = (member: string | undefined): member is keyof typeof SAID =>
  member !== undefined && Object.hasOwn(SAID, member);

/** A removable volume, mounted or not. */
export interface Volume {
  /** Its UDisks2 object. */
  readonly object: string;
  /** What is ejected with it: a drive's object, or a disc image's whole
   *  loop device. */
  readonly holder: string;
  /** The device file (`/dev/sdb1`). */
  readonly device: string;
  /** What tells the disc or card in a drive from the next one. */
  readonly medium: string;
  readonly label: string;
  readonly readOnly: boolean;
  readonly folders: readonly string[];
}

/** UDisks2 sends paths as bytes that end with a zero. */
const path = (value: DBusValue | undefined) =>
  value instanceof Uint8Array ? (new TextDecoder().decode(value).split("\0")[0] ?? "") : "";

/** The volumes that come and go: not the system's own disks. */
export function readVolumes(objects: ManagedObjects, uid: number): Volume[] {
  const volumes: Volume[] = [];
  for (const [object, held] of objects) {
    const block = held[BLOCK];
    const files = held[FILES];
    if (!block || !files || block["HintIgnore"] === true) continue;
    // A partition's image is its table's.
    const table = text(held[`${UD}.Partition`]?.["Table"]) || object;
    const loop = objects.get(table)?.[LOOP];
    const drive = text(block["Drive"]);
    if (loop ? number(loop["SetupByUID"]) !== uid : block["HintSystem"] !== false) continue;
    const folders = list(files["MountPoints"]).map(path).filter(Boolean);
    const device = path(block["Device"]);
    volumes.push({
      object,
      holder: loop || drive === NONE || !drive ? table : drive,
      device,
      medium: `${text(block["IdUUID"])} ${String(number(block["Size"]))}`,
      label:
        text(block["IdLabel"]) ||
        folders[0]?.slice(folders[0].lastIndexOf("/") + 1) ||
        device.slice(device.lastIndexOf("/") + 1),
      readOnly: block["ReadOnly"] === true,
      folders,
    });
  }
  return volumes;
}

/** Lets go of the files of a drive that another program of Yore's ejects. */
export function hearDrivesLeave(session: DBusConnection): () => void {
  return session.subscribe(DRIVES, ({ member, body }) => {
    const folder = text(body?.[0]);
    if (folder && isSaid(member)) void SAID[member](folder);
  });
}

const isBusy = (error: unknown) => error instanceof DBusError && error.code.endsWith(".DeviceBusy");

/** Why UDisks2 refused, for the user. */
function refusal(error: unknown, label: string): Error {
  const code = error instanceof DBusError ? error.code : "";
  if (isBusy(error))
    return new Error(`“${label}” is in use. Close the programs that use it, then try again.`);
  if (code.includes("NotAuthorized"))
    return new Error(`You don’t have permission to eject “${label}”.`);
  return error instanceof Error ? error : new Error(String(error));
}

/** `automount` mounts what is plugged in, while it says so: the desktop's to
 *  do, once. What was not mounted waits for `mountWaiting`. The bus is asked
 *  for by the first that reads the drives. On `session`'s the other programs
 *  of Yore's hear of a drive that is ejected (`hearDrivesLeave`). */
export function openDrives(options: {
  readonly bus: () => Promise<DBusConnection>;
  readonly session?: () => Promise<DBusConnection>;
  readonly uid: number;
  readonly automount?: () => boolean;
}): DriveHost & { mountWaiting(): void; dispose(): void } {
  const listeners = new Set<Parameters<DriveHost["subscribe"]>[0]>();
  const waiting = new Set<() => void>();
  /** Those already mounted once: one the user ejected stays out. */
  const met = new Map<string, string>();
  let objects: ManagedObjects = new Map();
  let volumes: readonly Volume[] = [];
  let mounted: readonly MountedDrive[] = [];
  let stop: (() => void) | null = null;
  let disposed = false;
  let opened: Promise<DBusConnection> | null = null;

  const call = async (object: string, iface: string, member: string) => {
    const bus = await open();
    return bus.call({
      destination: UD,
      path: object,
      interface: iface,
      member,
      signature: "a{sv}",
      body: [new Map()],
      timeout: ASKED_TIMEOUT_MS,
    });
  };
  const mount = async (volume: Volume) => {
    met.set(volume.object, volume.medium);
    try {
      await call(volume.object, FILES, "Mount");
    } catch (error) {
      if (!(error instanceof DBusError && error.code.endsWith(".AlreadyMounted"))) throw error;
    }
  };
  /** Unmounts it once nobody at Yore holds a file there only to find it again.
   *  What a program really uses keeps it, and is said to. */
  const unmount = async (volume: Volume) => {
    const session = await options.session?.().catch(() => null);
    const say = async (member: keyof typeof SAID) => {
      for (const folder of volume.folders) {
        session?.emit(DRIVES.path, DRIVES.interface, member, { signature: "s", body: [folder] });
        await SAID[member](folder);
      }
    };
    for (let tries = 1; ; tries++) {
      await say("Leaving");
      try {
        await call(volume.object, FILES, "Unmount");
        await say("Gone");
        return;
      } catch (error) {
        if (!isBusy(error) || tries >= BUSY.tries) {
          await say("Stays");
          throw error;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, BUSY.waitMs));
    }
  };
  const mountWaiting = () => {
    if (!options.automount?.()) return;
    for (const volume of volumes)
      if (!volume.folders.length && !met.has(volume.object))
        mount(volume).catch((error: unknown) => {
          console.warn(`[drives] ${volume.device} was not mounted:`, String(error));
        });
  };
  const heard = (next: ManagedObjects | null) => {
    objects = next ?? new Map();
    volumes = readVolumes(objects, options.uid);
    // A drive's object stays when its disc or card is taken out.
    for (const [object, medium] of met)
      if (!volumes.some((volume) => volume.object === object && volume.medium === medium))
        met.delete(object);
    const before = mounted;
    mounted = volumes.flatMap((volume) =>
      volume.folders.slice(0, 1).map((folder) => ({
        path: folder,
        label: volume.label,
        readOnly: volume.readOnly,
      })),
    );
    const missing = (from: readonly MountedDrive[], other: readonly MountedDrive[]) =>
      from.filter((each) => !other.some((had) => had.path === each.path)).map((each) => each.path);
    const came = missing(mounted, before);
    const went = missing(before, mounted);
    for (const wake of waiting) wake();
    if (came.length || went.length) for (const listener of listeners) listener(came, went);
    for (const volume of volumes) if (volume.folders.length) met.set(volume.object, volume.medium);
    mountWaiting();
  };
  const open = () =>
    (opened ??= options.bus().then((bus) => {
      if (!disposed) stop = followObjects(bus, UD, "/org/freedesktop/UDisks2", heard);
      return bus;
    }));
  const read = () => {
    open().catch((error: unknown) => {
      console.warn("[drives] UDisks2 cannot be reached:", String(error));
    });
  };
  /** Resolves with what `find` finds, now or once the drives change. */
  const until = <T>(find: () => T | undefined, timeout: number) =>
    new Promise<T | undefined>((resolve) => {
      const done = (value: T | undefined) => {
        waiting.delete(look);
        clearTimeout(timer);
        resolve(value);
      };
      const look = () => {
        const found = find();
        if (found !== undefined) done(found);
      };
      const timer = setTimeout(() => {
        done(undefined);
      }, timeout);
      waiting.add(look);
      look();
    });

  if (options.automount) read();
  return {
    mountWaiting,
    mounted() {
      read();
      return mounted;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async mountImage(file) {
      await open();
      // UDisks2 wants the open file itself, which its own tool hands over.
      const device = await new Promise<string>((resolve, reject) => {
        execFile(
          "udisksctl",
          ["loop-setup", "--read-only", "--file", file],
          { timeout: ASKED_TIMEOUT_MS },
          (error, out, complaint) => {
            const made = /(\/dev\/loop\d+)/.exec(out)?.[1];
            if (made) resolve(made);
            else if (complaint.includes("NotAuthorized"))
              reject(new Error("you don’t have permission"));
            else reject(new Error(complaint.trim() || error?.message || "it could not be opened"));
          },
        );
      });
      const inImage = () =>
        volumes.find((volume) => path(objects.get(volume.holder)?.[BLOCK]?.["Device"]) === device);
      const volume = await until(inImage, IMAGE_TIMEOUT_MS);
      if (!volume) {
        const whole = [...objects].find(([, held]) => path(held[BLOCK]?.["Device"]) === device);
        if (whole) await call(whole[0], LOOP, "Delete").catch(() => {});
        throw new Error("it has no files that this computer can read");
      }
      await mount(volume);
      const folder = await until(() => inImage()?.folders[0], IMAGE_TIMEOUT_MS);
      if (!folder) throw new Error("it took too long. Try again");
      return folder;
    },
    async eject(folder) {
      const volume = volumes.find((each) => each.folders.includes(folder));
      if (!volume) throw new Error("It is already ejected.");
      const { holder, label } = volume;
      try {
        for (const each of volumes)
          if (each.holder === holder) {
            met.set(each.object, each.medium);
            if (each.folders.length) await unmount(each);
          }
        const held = objects.get(holder);
        const drive = held?.[`${UD}.Drive`];
        if (held?.[LOOP]) await call(holder, LOOP, "Delete");
        else if (drive?.["CanPowerOff"] === true) await call(holder, `${UD}.Drive`, "PowerOff");
        else if (drive?.["Ejectable"] === true) await call(holder, `${UD}.Drive`, "Eject");
      } catch (error) {
        throw refusal(error, label);
      }
    },
    dispose() {
      disposed = true;
      stop?.();
      listeners.clear();
      waiting.clear();
    },
  };
}
