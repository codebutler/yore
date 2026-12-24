// The servers `yore-mounts` holds: each a folder of this computer from when it
// is connected until it is disconnected, whatever the server does meanwhile.
import { mkdirSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import {
  parseServerAddress,
  serverLabel,
  writeServerAddress,
  type FileServer,
  type ServerAddress,
  type ServerLogin,
} from "../../../sdk/platform/file-servers.ts";
import type {
  FileServersService,
  KeptServer,
} from "../../../sdk/platform/native/linux/file-servers-bus.ts";
import {
  createFileServer,
  type FileVolume,
  type Limits,
} from "../../../sdk/platform/native/linux/fuse/files.ts";
import type { FuseHost, FuseMount } from "../../../sdk/platform/native/linux/fuse/mount.ts";
import type { FuseServer } from "../../../sdk/platform/native/linux/fuse/wire.ts";
import { YoreError } from "../../../sdk/std/errors.ts";
import { plainName } from "../../../sdk/std/plain-name.ts";

export type Login = Omit<ServerLogin, "remember"> | null;

/** A folder of a server's, not mounted yet. */
export interface RemoteFolder {
  readonly volume: FileVolume;
  readonly limits?: Partial<Limits>;
  /** Connects, to learn whether it lets us in (EACCES when not). */
  check(): Promise<void>;
  close(): Promise<void>;
}

/** One way of speaking to servers. */
export interface Protocol {
  /** It may know the user without a password. */
  readonly hasKeys?: boolean;
  /** Its servers have a top, which can be a folder here, too. */
  readonly hasTop?: boolean;
  open(address: ServerAddress, login: Login): RemoteFolder;
  /** What folders a server has. */
  folders(address: ServerAddress, login: Login): Promise<readonly string[]>;
}

export interface PluggedDevice {
  readonly id: string;
  readonly name: string;
}

export interface PasswordKeeper {
  find(address: ServerAddress, user: string): Promise<string | null>;
  keep(address: ServerAddress, user: string, password: string): Promise<void>;
  forget(address: ServerAddress, user: string): Promise<void>;
}

export interface ServersOptions {
  readonly protocols: Readonly<Record<ServerAddress["kind"], Protocol>>;
  readonly passwords: PasswordKeeper;
  readonly devices: {
    /** Those that are plugged in. */
    list(): readonly PluggedDevice[];
    open(id: string): RemoteFolder;
  };
  /** Where the folders are made. */
  readonly folder: string;
  mount(path: string, name: string, serve: (host: FuseHost) => FuseServer): Promise<FuseMount>;
  readKept(): readonly KeptServer[];
  writeKept(servers: readonly KeptServer[]): void;
  /** What `read` says has changed. */
  changed(): void;
}

interface Held {
  readonly label: string;
  readonly what: FileServer["what"];
  user: string;
  state: FileServer["state"];
  path: string | null;
  remote: RemoteFolder | null;
  mount: FuseMount | null;
  /** Connecting: whoever asks meanwhile waits for the same. */
  under: Promise<string> | null;
  /** Going away: whoever connects to it meanwhile waits for the end of that. */
  leaving: Promise<void> | null;
}

/** How long the files that programs had open in a folder that goes have to be
 *  sent. (One that is not is kept: see staged.ts.) */
const FINISH_MS = 15_000;
/** How long a server or a device has to let us go. */
const CLOSE_MS = 2000;

/** A name for a folder here, whatever the server's is. */
const folderName = (label: string) =>
  plainName(label.replaceAll("/", " ").replace(/^[.\s]+/, "") || "Server").replace(/^[.\s]+/, "") ||
  "Server";

export function createServers(options: ServersOptions): FileServersService & {
  /** Whether nothing is connected, nor about to be. */
  isIdle(): boolean;
  dispose(): Promise<void>;
} {
  const held = new Map<string, Held>();
  const addressOf = (typed: string): ServerAddress => {
    const address = parseServerAddress(typed);
    if (!address) throw new YoreError(`“${typed}” is not a server address`, "EINVAL");
    return address;
  };

  /** Who to be there: as asked, as the last time, or a guest. A name without a
   *  password counts with the one that is kept. */
  const loginFor = async (address: ServerAddress, id: string, asked: Login): Promise<Login> => {
    if (asked?.password) return asked;
    const user =
      asked?.user || address.user || options.readKept().find((each) => each.id === id)?.user;
    if (!user) return asked;
    const password = await options.passwords.find(address, user);
    if (password === null && !options.protocols[address.kind].hasKeys)
      throw new YoreError(`Enter the password for ${user}`, "EACCES");
    return { user, password: password ?? "", trust: asked?.trust ?? "" };
  };

  const freePath = (label: string) => {
    const name = folderName(label);
    for (let nth = 1; ; nth++) {
      const path = join(options.folder, nth === 1 ? name : `${name} ${String(nth)}`);
      if (![...held.values()].some((each) => each.path === path)) return path;
    }
  };

  /** Resolves when `remote` is closed, or does not answer to that. */
  const closed = async (remote: RemoteFolder) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((done) => {
      timer = setTimeout(done, CLOSE_MS);
    });
    await Promise.race([remote.close().catch(() => {}), late]);
    clearTimeout(timer);
  };

  const leave = async (id: string, each: Held, force: boolean) => {
    const { mount, path } = each;
    await mount?.unmount(force);
    if (path)
      try {
        rmdirSync(path);
      } catch {
        // It is empty, or was never made.
      }
    each.mount = null;
    each.path = null;
    if (mount) {
      each.state = "closing";
      options.changed();
      // What was open in it is closed only now that nobody can write to it.
      await mount.finish(FINISH_MS);
    }
    // A device takes no second session: whoever wants it again waits for this.
    if (each.remote) await closed(each.remote);
    if (held.get(id) === each) held.delete(id);
    options.changed();
  };

  /** Takes the folder away, and what stands behind it. */
  const drop = async (id: string, each: Held, force: boolean): Promise<void> => {
    if (each.leaving)
      try {
        await each.leaving;
        return;
      } catch (error) {
        if (!force) throw error;
      }
    each.leaving = leave(id, each, force);
    try {
      await each.leaving;
    } finally {
      each.leaving = null;
    }
  };

  /** Resolves when `id` is not just going away. */
  const gone = async (id: string) => {
    await held.get(id)?.leaving?.catch(() => {});
  };

  /** Makes it a folder here. */
  async function attach(id: string, each: Held, remote: RemoteFolder): Promise<string> {
    each.remote = remote;
    await remote.check();
    const path = freePath(each.label);
    each.path = path;
    mkdirSync(path, { recursive: true, mode: 0o700 });
    const mount = await options.mount(path, "yore-server", (host) =>
      createFileServer(remote.volume, {
        ...host,
        ...(remote.limits && { limits: remote.limits }),
        there(isThere) {
          if (each.state === "closing") return;
          each.state = isThere ? "on" : "lost";
          options.changed();
        },
      }),
    );
    each.mount = mount;
    each.state = "on";
    // Somebody unmounted it by hand.
    void mount.ended.then(() => {
      if (held.get(id) === each) void drop(id, each, true);
    });
    options.changed();
    return path;
  }

  async function open(
    id: string,
    address: ServerAddress,
    each: Held,
    asked: ServerLogin | null,
  ): Promise<string> {
    const login = await loginFor(address, id, asked);
    each.user = login?.user ?? "";
    const path = await attach(id, each, options.protocols[address.kind].open(address, login));
    options.writeKept([
      ...options.readKept().filter((other) => other.id !== id),
      { id, user: each.user },
    ]);
    if (asked?.remember && asked.password)
      await options.passwords.keep(address, asked.user, asked.password).catch((error: unknown) => {
        // The folder is there all the same; the next time it is asked for.
        console.warn("[yore-mounts] the password is not kept:", String(error));
      });
    return path;
  }

  /** Has `work` make a folder of what `id` is; whoever asks meanwhile waits for
   *  the same. */
  const connecting = async (
    id: string,
    made: Pick<Held, "label" | "what" | "user">,
    work: (each: Held) => Promise<string>,
  ): Promise<string> => {
    const each: Held = {
      ...made,
      state: "connecting",
      path: null,
      remote: null,
      mount: null,
      under: null,
      leaving: null,
    };
    held.set(id, each);
    options.changed();
    try {
      return await (each.under = work(each));
    } catch (error) {
      await drop(id, each, true);
      throw error;
    } finally {
      each.under = null;
    }
  };

  let plugged = options.devices.list();

  return {
    read: () => [
      ...Array.from(held, ([id, { label, what, user, state, path, mount }]) => ({
        id,
        what,
        label,
        user,
        state,
        path: mount ? path : null,
      })),
      ...plugged
        .filter(({ id }) => !held.has(id))
        .map(({ id, name }) => ({
          id,
          what: "device" as const,
          label: name,
          user: "",
          state: "off" as const,
          path: null,
        })),
    ],
    folders: async (typed, login) => {
      const address = addressOf(typed);
      return options.protocols[address.kind].folders(
        address,
        await loginFor(address, writeServerAddress(address), login),
      );
    },
    async lookForDevices() {
      plugged = options.devices.list();
      options.changed();
      await Promise.all(
        Array.from(held)
          .filter(([id, { what }]) => what === "device" && !plugged.some((one) => one.id === id))
          .map(([id, each]) => drop(id, each, true)),
      );
    },
    async connect(typed, login) {
      const device = plugged.find(({ id }) => id === typed);
      if (device) {
        await gone(typed);
        const had = held.get(typed);
        if (had) return had.under ?? had.path ?? "";
        return connecting(typed, { label: device.name, what: "device", user: "" }, (each) =>
          attach(typed, each, options.devices.open(typed)),
        );
      }
      const address = addressOf(typed);
      if (!address.folder && !options.protocols[address.kind].hasTop)
        throw new YoreError("Choose one of the server's folders", "EINVAL");
      const id = writeServerAddress(address);
      await gone(id);
      // Somebody else may have connected to it while it went away.
      for (let there = held.get(id); there; there = held.get(id)) {
        if (there.under) return there.under;
        // One that is there stays, also while its server does not answer.
        if (there.path && !login) return there.path;
        await drop(id, there, there.state === "lost");
      }
      return connecting(
        id,
        { label: serverLabel(address), what: "server", user: login?.user ?? "" },
        (each) => open(id, address, each, login),
      );
    },
    async disconnect(id) {
      const each = held.get(id);
      if (!each) return;
      await each.under?.catch(() => {});
      try {
        await drop(id, each, each.state === "lost");
      } catch (error) {
        if ((error as { code?: string }).code !== "EBUSY") throw error;
        throw new YoreError(
          `“${each.label}” is in use. Close the programs that use it, then try again.`,
          "EBUSY",
        );
      }
    },
    async forget(id) {
      await this.disconnect(id);
      const user = options.readKept().find((each) => each.id === id)?.user;
      options.writeKept(options.readKept().filter((each) => each.id !== id));
      if (user) await options.passwords.forget(addressOf(id), user);
    },
    isIdle: () => held.size === 0 && plugged.length === 0,
    async dispose() {
      await Promise.all(Array.from(held, ([id, each]) => drop(id, each, true).catch(() => {})));
    },
  };
}
