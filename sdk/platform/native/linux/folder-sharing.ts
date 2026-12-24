// Yore's file server on Linux as Settings sees it: what the user chose, in a
// file only the user reads, and systemd, which listens for the server and starts
// it when somebody comes. Ports below 1024 are the computer's, so to open one is
// an administrator's to allow (polkit asks).
import {
  existsSync,
  type FSWatcher,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  watch,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { errorText } from "../../../std/errors.ts";
import { isRecord } from "../../../std/record.ts";
import type { FolderSharingHost, FolderSharingState } from "../../folder-sharing.ts";
import { DBusError, type DBusConnection } from "./dbus/connection.ts";
import { list, text } from "./dbus/objects.ts";
import type { DBusValue } from "./dbus/wire.ts";
import { BRIDGE } from "./qemu/network.ts";

export interface FolderSharingChoice extends Omit<FolderSharingState, "connected"> {
  /** The password's NT hash, in hexadecimal. */
  readonly password: string | null;
}

const NOTHING: FolderSharingChoice = {
  network: false,
  user: null,
  password: null,
  machines: false,
  change: [],
};

export const folderSharingFile = (settings: string) => `${settings}/file-sharing.json`;

export function readFolderSharing(file: string): FolderSharingChoice {
  let said: unknown;
  try {
    said = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return NOTHING;
  }
  if (!isRecord(said)) return NOTHING;
  const { network, user, password, machines, change } = said;
  const isAccount =
    typeof user === "string" && typeof password === "string" && /^[0-9a-f]{32}$/.test(password);
  return {
    network: network === true,
    user: isAccount ? user : null,
    password: isAccount ? password : null,
    machines: machines === true,
    change: Array.isArray(change)
      ? (change as unknown[]).filter((each) => typeof each === "string")
      : [],
  };
}

/** Writes a file nobody else can read, whole or not at all. */
export function writePrivately(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const draft = `${file}.${String(process.pid)}`;
  writeFileSync(draft, JSON.stringify(value), { mode: 0o600 });
  renameSync(draft, file);
}

/** Where the file server says who is connected. */
export const connectedFile = (runtime: string) => `${runtime}/yore/sharing-connected.json`;

function readConnected(file: string): string[] {
  try {
    const said: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(said)
      ? (said as unknown[]).filter((each) => typeof each === "string")
      : [];
  } catch {
    return [];
  }
}

const LOOK_MS = 2000;

/** What tells one state of `file` from the next. */
function stateOf(file: string): string {
  try {
    const { ino, size, mtimeMs, ctimeMs } = statSync(file);
    return `${String(ino)} ${String(size)} ${String(mtimeMs)} ${String(ctimeMs)}`;
  } catch {
    return "";
  }
}

/** Tells when somebody writes `file`, which may not be there yet. */
export function watchFile(file: string, changed: () => void, lookMs = LOOK_MS): () => void {
  let wait: ReturnType<typeof setTimeout> | null = null;
  let watcher: FSWatcher;
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    watcher = watch(dirname(file), (_event, name) => {
      if (name !== null && !file.endsWith(`/${name}`)) return;
      wait ??= setTimeout(() => {
        wait = null;
        changed();
      }, 50);
    });
  } catch (error) {
    // The user has no watches left, say. A folder that is no longer shared has
    // to be let go all the same.
    console.warn(`[folder-sharing] looks at ${file} from time to time:`, error);
    let seen = stateOf(file);
    const look = setInterval(() => {
      const now = stateOf(file);
      if (now === seen) return;
      seen = now;
      changed();
    }, lookMs);
    return () => {
      clearInterval(look);
    };
  }
  return () => {
    watcher.close();
    if (wait) clearTimeout(wait);
  };
}

type Part = "yore-share" | "yore-share-machines";
const SYSTEMD = "org.freedesktop.systemd1";

/** Has systemd listen for a part of the server from now on, or stop. */
async function listen(bus: DBusConnection, part: Part, uid: number, on: boolean): Promise<void> {
  const unit = `${part}@${String(uid)}.socket`;
  const manager = (member: string, signature: string, body: readonly DBusValue[]) =>
    bus.call({
      destination: SYSTEMD,
      path: "/org/freedesktop/systemd1",
      interface: `${SYSTEMD}.Manager`,
      member,
      signature,
      body,
      interactive: true,
      // The user is asked meanwhile.
      timeout: 0,
    });
  if (!on) {
    await manager("DisableUnitFiles", "asb", [[unit], false]);
    await manager("Reload", "", []);
    await manager("StopUnit", "ss", [unit, "replace"]);
    await manager("StopUnit", "ss", [unit.replace(".socket", ".service"), "replace"]);
    return;
  }
  // Two that listen on one port would each get some of who comes.
  const [enabled] = await manager("ListUnitFilesByPatterns", "asas", [
    ["enabled"],
    [`${part}@*.socket`],
  ]);
  if (list(enabled).some((each) => !text(list(each)[0]).endsWith(`/${unit}`)))
    throw new Error("Another user already has this turned on. Only one user can.");
  // First: who may do this may do the rest, and is asked once.
  await manager("EnableUnitFiles", "asbb", [[unit], false, false]);
  await manager("Reload", "", []);
  // The machines' part starts with their network.
  if (part === "yore-share" || existsSync(`/sys/class/net/${BRIDGE}`))
    await manager("StartUnit", "ss", [unit, "replace"]);
}

/** What went wrong, for the user. */
function why(error: unknown): Error {
  if (!(error instanceof DBusError))
    return error instanceof Error ? error : new Error(errorText(error));
  const say = /AccessDenied|InteractiveAuthorizationRequired|NotAuthorized/.test(error.code)
    ? "Nothing changed. An administrator has to allow this."
    : /NoSuchUnit|FileNotFound/.test(error.code)
      ? "Yore's file server is not installed."
      : /ServiceUnknown/.test(error.code)
        ? "Only a computer with systemd can share folders."
        : error.message;
  return new Error(say, { cause: error });
}

export function linuxFolderSharing(options: {
  /** Yore's settings folder. */
  readonly settings: string;
  readonly uid: number;
  /** `$XDG_RUNTIME_DIR`. */
  readonly runtime: string;
  bus(): Promise<DBusConnection>;
}): FolderSharingHost {
  const file = folderSharingFile(options.settings);
  const connected = connectedFile(options.runtime);
  const write = (part: Partial<FolderSharingChoice>) => {
    writePrivately(file, { ...readFolderSharing(file), ...part });
  };
  const turn = async (part: Part, key: "network" | "machines", on: boolean) => {
    // Off is off at once: the server turns everybody away from now on, also
    // while systemd still listens.
    if (!on) write({ [key]: false });
    try {
      await listen(await options.bus(), part, options.uid, on);
    } catch (error) {
      if (on) throw why(error);
      console.warn(`[file sharing] ${part} still listens:`, errorText(error));
    }
    if (on) write({ [key]: true });
  };
  return {
    read() {
      const { network, user, machines, change } = readFolderSharing(file);
      return { network, user, machines, change, connected: readConnected(connected) };
    },
    onChange(listener) {
      const stops = [file, connected].map((each) => watchFile(each, listener));
      return () => {
        for (const stop of stops) stop();
      };
    },
    async setNetwork(on) {
      if (on && !readFolderSharing(file).password)
        throw new Error("Give a name and a password first.");
      await turn("yore-share", "network", on);
    },
    setAccount: (user, password) => {
      write({ user, password: Buffer.from(password).toString("hex") });
    },
    setMachines: (on) => turn("yore-share-machines", "machines", on),
    setChange: (folder, on) => {
      const others = readFolderSharing(file).change.filter((each) => each !== folder);
      write({ change: on ? [...others, folder] : others });
    },
  };
}
