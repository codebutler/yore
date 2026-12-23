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

export interface PasswordKeeper {
  find(address: ServerAddress, user: string): Promise<string | null>;
  keep(address: ServerAddress, user: string, password: string): Promise<void>;
  forget(address: ServerAddress, user: string): Promise<void>;
}

export interface ServersOptions {
  readonly protocols: Readonly<Record<ServerAddress["kind"], Protocol>>;
  readonly passwords: PasswordKeeper;
  /** Where the folders are made. */
  readonly folder: string;
  mount(path: string, name: string, serve: (host: FuseHost) => FuseServer): Promise<FuseMount>;
  readKept(): readonly KeptServer[];
  writeKept(servers: readonly KeptServer[]): void;
  /** What `read` says has changed. */
  changed(): void;
}

interface Held {
  readonly address: ServerAddress;
  user: string;
  state: FileServer["state"];
  path: string | null;
  remote: RemoteFolder | null;
  mount: FuseMount | null;
  /** Connecting: whoever asks meanwhile waits for the same. */
  under: Promise<string> | null;
}

/** A name for a folder here, whatever the server's is. */
const folderName = (label: string) =>
  // oxlint-disable-next-line no-control-regex -- what no folder's name should have
  label
    .replace(/[/\u0000-\u001f\u007f]/g, " ")
    .replace(/^\.+/, "")
    .slice(0, 100)
    .trim() || "Server";

export function createServers(options: ServersOptions): FileServersService & {
  /** Whether nothing is connected, nor about to be. */
  isIdle(): boolean;
  dispose(): Promise<void>;
} {
  const held = new Map<string, Held>();
  const addressOf = (typed: string): ServerAddress => {
    const address = parseServerAddress(typed);
    if (!address) throw new YoreError(`“${typed}” is no server's address`, "EINVAL");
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
      throw new YoreError(`The password of ${user} is needed`, "EACCES");
    return { user, password: password ?? "", trust: asked?.trust ?? "" };
  };

  const freePath = (label: string) => {
    const name = folderName(label);
    for (let nth = 1; ; nth++) {
      const path = join(options.folder, nth === 1 ? name : `${name} ${String(nth)}`);
      if (![...held.values()].some((each) => each.path === path)) return path;
    }
  };

  /** Takes the folder away, and what stands behind it. */
  const drop = async (id: string, each: Held, force: boolean) => {
    await each.mount?.unmount(force);
    if (held.get(id) === each) held.delete(id);
    options.changed();
    void each.remote?.close().catch(() => {});
    if (each.path)
      try {
        rmdirSync(each.path);
      } catch {
        // It is empty, or was never made.
      }
  };

  async function open(id: string, each: Held, asked: ServerLogin | null): Promise<string> {
    const { address } = each;
    const login = await loginFor(address, id, asked);
    each.user = login?.user ?? "";
    const remote = options.protocols[address.kind].open(address, login);
    each.remote = remote;
    await remote.check();
    const path = freePath(serverLabel(address));
    each.path = path;
    mkdirSync(path, { recursive: true, mode: 0o700 });
    const mount = await options.mount(path, "yore-server", (host) =>
      createFileServer(remote.volume, {
        ...host,
        ...(remote.limits && { limits: remote.limits }),
        there(isThere) {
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
    options.writeKept([
      ...options.readKept().filter((other) => other.id !== id),
      { id, user: each.user },
    ]);
    if (asked?.remember && asked.password)
      await options.passwords.keep(address, asked.user, asked.password).catch((error: unknown) => {
        // The folder is there all the same; the next time it is asked for.
        console.warn("[yore-mounts] the password is not kept:", String(error));
      });
    options.changed();
    return path;
  }

  return {
    read: () =>
      Array.from(held, ([id, { address, user, state, path, mount }]) => ({
        id,
        label: serverLabel(address),
        user,
        state,
        path: mount ? path : null,
      })),
    folders: async (typed, login) => {
      const address = addressOf(typed);
      return options.protocols[address.kind].folders(
        address,
        await loginFor(address, writeServerAddress(address), login),
      );
    },
    async connect(typed, login) {
      const address = addressOf(typed);
      if (!address.folder && !options.protocols[address.kind].hasTop)
        throw new YoreError("Choose one of the server's folders", "EINVAL");
      const id = writeServerAddress(address);
      const there = held.get(id);
      if (there?.under) return there.under;
      // One that is there stays, also while its server does not answer.
      if (there?.path && !login) return there.path;
      if (there) await drop(id, there, there.state === "lost");
      const each: Held = {
        address,
        user: login?.user ?? "",
        state: "connecting",
        path: null,
        remote: null,
        mount: null,
        under: null,
      };
      held.set(id, each);
      options.changed();
      try {
        return await (each.under = open(id, each, login));
      } catch (error) {
        await drop(id, each, true);
        throw error;
      } finally {
        each.under = null;
      }
    },
    async disconnect(id) {
      const each = held.get(id);
      if (!each) return;
      await each.under?.catch(() => {});
      try {
        await drop(id, each, each.state === "lost");
      } catch (error) {
        if ((error as { code?: string }).code !== "EBUSY") throw error;
        throw new YoreError(`“${serverLabel(each.address)}” is in use by a program.`, "EBUSY");
      }
    },
    async forget(id) {
      await this.disconnect(id);
      const user = options.readKept().find((each) => each.id === id)?.user;
      options.writeKept(options.readKept().filter((each) => each.id !== id));
      if (user) await options.passwords.forget(addressOf(id), user);
    },
    isIdle: () => held.size === 0,
    async dispose() {
      await Promise.all(Array.from(held, ([id, each]) => drop(id, each, true).catch(() => {})));
    },
  };
}
