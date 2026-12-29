// The file servers on the session bus (`computer.yore.FileServers`): what
// `yore-mounts` offers, and how an app sees it.
//
// The ones the user keeps are in a file, so that they are known while that
// process does not run: it is started by the first that connects to one, and
// ends when nothing is connected.
import { join } from "node:path";
import { YoreError } from "../../../std/errors.ts";
import {
  parseServerAddress,
  serverLabel,
  writeServerAddress,
  type FileServer,
  type FileServersHost,
  type FoundServer,
  type ServerLogin,
} from "../../file-servers.ts";
import { plainName } from "../../../std/plain-name.ts";
import { hearServices } from "./avahi.ts";
import { DBusError, type DBusConnection } from "./dbus/connection.ts";
import { list, readProperties, text } from "./dbus/objects.ts";
import { Variant, type DBusValue } from "./dbus/wire.ts";
import { followFile, readText, replaceFile } from "./kept-file.ts";

export const FILE_SERVERS_BUS_NAME = "computer.yore.FileServers";
const PATH = "/computer/yore/FileServers";
const ERROR = "computer.yore.Error.";
const BUS = "org.freedesktop.DBus";
/** The keyring may have to be opened, with a password. */
const ASKED_MS = 180_000;

/** One the user keeps. */
export interface KeptServer {
  readonly id: string;
  /** Who it was last opened as; "" as a guest. */
  readonly user: string;
}

export const keptServersFile = (config: string): string => join(config, "yore/file-servers.json");

export function parseKeptServers(said: string): KeptServer[] {
  const all: unknown = JSON.parse(said || "[]");
  if (!Array.isArray(all)) return [];
  return all.flatMap((each: unknown) => {
    const { id, user } = (each ?? {}) as Record<string, unknown>;
    return typeof id === "string" && typeof user === "string" && parseServerAddress(id)
      ? [{ id, user }]
      : [];
  });
}

export const writeKeptServers = (file: string, servers: readonly KeptServer[]): void => {
  replaceFile(file, `${JSON.stringify(servers, null, 2)}\n`);
};

const STATES = ["off", "connecting", "on", "lost", "closing"] as const;
const isState = (word: string): word is FileServer["state"] =>
  (STATES as readonly string[]).includes(word);

/** A refusal with its code, over the bus and back. */
const asBusError = (error: unknown) =>
  new DBusError(
    ERROR + (error instanceof YoreError ? String(error.code) : "EIO"),
    error instanceof Error ? error.message : String(error),
  );
const fromBusError = (error: unknown): unknown =>
  error instanceof DBusError && error.code.startsWith(ERROR)
    ? new YoreError(error.message, error.code.slice(ERROR.length), { cause: error })
    : error;

export type FileServersService = Pick<
  FileServersHost,
  "folders" | "connect" | "disconnect" | "forget" | "lookForDevices"
> & {
  /** Those it holds: connected, or about to be. */
  read(): readonly FileServer[];
};

/** Serves them; null when another process has the name. */
export async function serveFileServers(
  bus: DBusConnection,
  service: FileServersService,
): Promise<{ changed(): void; stop(): void } | null> {
  const wire = () =>
    service
      .read()
      .map(({ id, what, label, user, state, path }) => [id, what, label, user, state, path ?? ""]);
  const loginOf = (
    [user, password, trust]: readonly (DBusValue | undefined)[],
    keep: unknown,
  ): ServerLogin | null =>
    text(user) || text(password) || text(trust)
      ? {
          user: text(user),
          password: text(password),
          remember: keep === true,
          ...(text(trust) && { trust: text(trust) }),
        }
      : null;
  const doing = async (work: () => Promise<DBusValue[] | undefined>) => {
    try {
      return await work();
    } catch (error) {
      throw asBusError(error);
    }
  };
  const stop = bus.serve(PATH, [
    {
      name: FILE_SERVERS_BUS_NAME,
      methods: {
        Folders: {
          in: "ssss",
          out: "as",
          call: ([address, ...login]) =>
            doing(async () => [[...(await service.folders(text(address), loginOf(login, false)))]]),
        },
        Connect: {
          in: "ssssb",
          out: "s",
          call: ([address, user, password, trust, keep]) =>
            doing(async () => [
              await service.connect(text(address), loginOf([user, password, trust], keep)),
            ]),
        },
        LookForDevices: {
          in: "",
          out: "",
          call: () =>
            doing(async () => {
              await service.lookForDevices();
              return undefined;
            }),
        },
        Disconnect: {
          in: "s",
          out: "",
          call: ([id]) =>
            doing(async () => {
              await service.disconnect(text(id));
              return undefined;
            }),
        },
        Forget: {
          in: "s",
          out: "",
          call: ([id]) =>
            doing(async () => {
              await service.forget(text(id));
              return undefined;
            }),
        },
      },
      properties: { Servers: { signature: "a(ssssss)", read: wire } },
    },
  ]);
  if (!(await bus.own(FILE_SERVERS_BUS_NAME))) {
    stop();
    return null;
  }
  return {
    changed() {
      bus.emit(PATH, `${BUS}.Properties`, "PropertiesChanged", {
        signature: "sa{sv}as",
        body: [FILE_SERVERS_BUS_NAME, new Map([["Servers", new Variant("a(ssssss)", wire())]]), []],
      });
    },
    stop() {
      bus.disown(FILE_SERVERS_BUS_NAME);
      stop();
    },
  };
}

function readServers(said: DBusValue | undefined): FileServer[] {
  return list(said).flatMap((each) => {
    const [id, what, label, user, state, path] = list(each).map(text);
    if (!id || !isState(state ?? "")) return [];
    return [
      {
        id,
        what: what === "device" ? what : "server",
        label: label ?? id,
        user: user ?? "",
        state: state as FileServer["state"],
        path: path || null,
      },
    ];
  });
}

/** What servers call themselves on the network. */
const TYPES = {
  "_smb._tcp": "smb",
  "_sftp-ssh._tcp": "sftp",
  "_webdavs._tcp": "davs",
  "_webdav._tcp": "dav",
} as const;
const isType = (type: string): type is keyof typeof TYPES => Object.hasOwn(TYPES, type);

/** The file servers as an app sees them. */
export function linuxFileServers(options: {
  readonly bus: () => Promise<DBusConnection>;
  readonly systemBus: () => Promise<DBusConnection>;
  readonly config: string;
}): FileServersHost & { dispose(): void } {
  const file = keptServersFile(options.config);
  const listeners = new Set<() => void>();
  let kept: readonly KeptServer[] = [];
  let held: readonly FileServer[] = [];
  let stops: (() => void)[] | null = null;
  const tell = () => {
    for (const listener of listeners) listener();
  };
  const readKept = () => {
    try {
      kept = parseKeptServers(readText(file));
    } catch (error) {
      console.warn(`[file-servers] ${file} cannot be read:`, String(error));
    }
  };
  const failed = (error: unknown) => {
    console.warn("[file-servers] what is connected is not known:", String(error));
  };
  const readHeld = async (bus: DBusConnection) => {
    // Asking it would start it.
    const [runs] = await bus.call({
      destination: BUS,
      path: "/org/freedesktop/DBus",
      interface: BUS,
      member: "NameHasOwner",
      signature: "s",
      body: [FILE_SERVERS_BUS_NAME],
    });
    held =
      runs === true
        ? readServers(
            (await readProperties(bus, FILE_SERVERS_BUS_NAME, PATH, FILE_SERVERS_BUS_NAME))[
              "Servers"
            ],
          )
        : [];
    tell();
  };
  const follow = () => {
    if (stops) return;
    readKept();
    const mine: (() => void)[] = (stops = [
      followFile(file, () => {
        readKept();
        tell();
      }),
    ]);
    options
      .bus()
      .then(async (bus) => {
        if (stops !== mine) return;
        mine.push(
          bus.subscribe(
            { sender: FILE_SERVERS_BUS_NAME, path: PATH, interface: `${BUS}.Properties` },
            ({ body }) => {
              const said = (body?.[1] as ReadonlyMap<string, Variant> | undefined)?.get("Servers");
              if (!said) return;
              held = readServers(said.value);
              tell();
            },
          ),
          bus.subscribe({ sender: BUS, interface: BUS, member: "NameOwnerChanged" }, ({ body }) => {
            if (body?.[0] !== FILE_SERVERS_BUS_NAME || body[2]) return;
            held = [];
            tell();
          }),
        );
        await readHeld(bus);
      })
      .catch(failed);
  };
  const ask = async (member: string, signature: string, body: readonly DBusValue[]) => {
    const bus = await options.bus();
    try {
      return await bus.call({
        destination: FILE_SERVERS_BUS_NAME,
        path: PATH,
        interface: FILE_SERVERS_BUS_NAME,
        member,
        signature,
        body,
        timeout: ASKED_MS,
      });
    } catch (error) {
      throw fromBusError(error);
    }
  };
  const said = (login: ServerLogin | null) => [
    login?.user ?? "",
    login?.password ?? "",
    login?.trust ?? "",
  ];
  return {
    read() {
      follow();
      return [
        ...held,
        ...kept
          .filter(({ id }) => !held.some((each) => each.id === id))
          .map(({ id, user }): FileServer => {
            const address = parseServerAddress(id);
            const label = address ? serverLabel(address) : id;
            return { id, what: "server", label, user, state: "off", path: null };
          }),
      ].sort((a, b) => a.label.localeCompare(b.label));
    },
    subscribe(listener) {
      listeners.add(listener);
      follow();
      return () => {
        listeners.delete(listener);
      };
    },
    look(listener) {
      let stop: (() => void) | null = null;
      let isOver = false;
      // Then nobody is found, and an address can still be typed.
      const deaf = (error: unknown) => {
        console.warn("[file-servers] nobody looks for them:", String(error));
      };
      options.systemBus().then((bus) => {
        if (isOver) return;
        stop = hearServices(
          bus,
          Object.keys(TYPES),
          (services) => {
            listener(
              services.flatMap(({ name, type, host, port, says, isLocal }): FoundServer[] => {
                if (isLocal || !isType(type)) return [];
                const kind = TYPES[type];
                // (What it says is a stranger's word.)
                const address = parseServerAddress(
                  `${kind}://${host}:${String(port)}/${says.get("path") ?? ""}`,
                );
                return address
                  ? [{ name: plainName(name), kind, address: writeServerAddress(address) }]
                  : [];
              }),
            );
          },
          deaf,
        );
      }, deaf);
      return () => {
        isOver = true;
        stop?.();
      };
    },
    async folders(address, login) {
      const [all] = await ask("Folders", "ssss", [address, ...said(login)]);
      return list(all).map(text);
    },
    async connect(address, login) {
      const [path] = await ask("Connect", "ssssb", [
        address,
        ...said(login),
        login?.remember ?? false,
      ]);
      return text(path);
    },
    async lookForDevices() {
      await ask("LookForDevices", "", []);
    },
    async disconnect(id) {
      await ask("Disconnect", "s", [id]);
    },
    async forget(id) {
      await ask("Forget", "s", [id]);
    },
    dispose() {
      listeners.clear();
      for (const stop of stops ?? []) stop();
      stops = [];
    },
  };
}
