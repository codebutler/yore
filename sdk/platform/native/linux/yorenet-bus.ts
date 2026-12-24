// The YoreNet service on the session bus (`computer.yore.YoreNet`): what
// `yore-netd` says of itself, and how an app reads and switches it.
import type { YoreNetServiceHost, YoreNetServiceState } from "../../yorenet-service.ts";
import type { DBusConnection } from "./dbus/connection.ts";
import { number, properties, text, type Properties } from "./dbus/objects.ts";
import { Variant, type DBusValue } from "./dbus/wire.ts";

export const YORENET_BUS_NAME = "computer.yore.YoreNet";
const PATH = "/computer/yore/YoreNet";
const PROPERTIES = "org.freedesktop.DBus.Properties";

/** Each part of the state, by its property's name, and its type. */
const PARTS = {
  state: ["State", "s"],
  error: ["Error", "s"],
  relays: ["Relays", "u"],
  peerCount: ["Peers", "u"],
  roomCount: ["Rooms", "u"],
  txBytes: ["Sent", "t"],
  rxBytes: ["Received", "t"],
} as const satisfies Record<keyof YoreNetServiceState, readonly [string, string]>;
type Part = keyof typeof PARTS;
const parts = Object.keys(PARTS) as Part[];

const wire = (value: string | number, type: string): DBusValue =>
  type === "t" && typeof value === "number" ? BigInt(value) : value;

/** Serves the state; `changed` tells who listens. Returns null when another
 *  service has the name. */
export async function serveYoreNet(
  bus: DBusConnection,
  service: {
    read(): YoreNetServiceState;
    connect(): Promise<void>;
    disconnect(): Promise<void>;
  },
): Promise<{ changed(): void; stop(): void } | null> {
  const stop = bus.serve(PATH, [
    {
      name: YORENET_BUS_NAME,
      methods: {
        Connect: {
          in: "",
          out: "",
          call: async () => {
            await service.connect();
            return undefined;
          },
        },
        Disconnect: {
          in: "",
          out: "",
          call: async () => {
            await service.disconnect();
            return undefined;
          },
        },
      },
      properties: Object.fromEntries(
        parts.map((part) => {
          const [name, signature] = PARTS[part];
          return [name, { signature, read: () => wire(service.read()[part], signature) }];
        }),
      ),
    },
  ]);
  if (!(await bus.own(YORENET_BUS_NAME))) {
    stop();
    return null;
  }
  let said: YoreNetServiceState | null = null;
  return {
    changed() {
      const now = service.read();
      const news = parts.filter((part) => said?.[part] !== now[part]);
      said = now;
      if (!news.length) return;
      bus.emit(PATH, PROPERTIES, "PropertiesChanged", {
        signature: "sa{sv}as",
        body: [
          YORENET_BUS_NAME,
          new Map(
            news.map((part): [string, DBusValue] => {
              const [name, signature] = PARTS[part];
              return [name, new Variant(signature, wire(now[part], signature))];
            }),
          ),
          [],
        ],
      });
    },
    stop() {
      stop();
      bus.disown(YORENET_BUS_NAME);
    },
  };
}

function stateOf(held: Properties): YoreNetServiceState {
  const state = text(held["State"]);
  return {
    state: state === "online" || state === "connecting" ? state : "offline",
    error: text(held["Error"]),
    relays: number(held["Relays"]),
    peerCount: number(held["Peers"]),
    roomCount: number(held["Rooms"]),
    txBytes: number(held["Sent"]),
    rxBytes: number(held["Received"]),
  };
}

/** The service as an app sees it; asked (and started by the bus, when it does
 *  not run) by the first that reads it. */
export function linuxYoreNetService(
  connection: () => Promise<DBusConnection>,
): YoreNetServiceHost & { dispose(): void } {
  const listeners = new Set<() => void>();
  let held: Properties | null = null;
  let opened: Promise<DBusConnection> | null = null;
  let stops: (() => void)[] = [];
  const hear = (next: Properties | null) => {
    held = next;
    for (const listener of listeners) listener();
  };
  const readAll = async (bus: DBusConnection) => {
    const [all] = await bus.call({
      destination: YORENET_BUS_NAME,
      path: PATH,
      interface: PROPERTIES,
      member: "GetAll",
      signature: "s",
      body: [YORENET_BUS_NAME],
    });
    hear(properties(all));
  };
  const open = () =>
    (opened ??= connection().then((bus) => {
      stops = [
        bus.subscribe(
          { sender: YORENET_BUS_NAME, path: PATH, interface: PROPERTIES },
          (message) => {
            hear({ ...held, ...properties(message.body?.[1]) });
          },
        ),
        bus.subscribe(
          {
            sender: "org.freedesktop.DBus",
            interface: "org.freedesktop.DBus",
            member: "NameOwnerChanged",
          },
          (message) => {
            if (message.body?.[0] !== YORENET_BUS_NAME) return;
            if (message.body[2]) readAll(bus).catch(unreachable);
            else hear(null);
          },
        ),
      ];
      readAll(bus).catch(unreachable);
      return bus;
    }));
  const unreachable = (error: unknown) => {
    console.warn("[yorenet] the service cannot be reached:", String(error));
  };
  const ask = async (member: string) => {
    const bus = await open();
    // Connecting takes as long as the relays take to answer.
    await bus.call({
      destination: YORENET_BUS_NAME,
      path: PATH,
      interface: YORENET_BUS_NAME,
      member,
      timeout: 120_000,
    });
  };
  return {
    offers: new Set(["files"]),
    read() {
      open().catch(unreachable);
      return held && stateOf(held);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    connect: () => ask("Connect"),
    disconnect: () => ask("Disconnect"),
    dispose() {
      listeners.clear();
      for (const stop of stops) stop();
    },
  };
}
