// The machines' own network: a bridge NetworkManager makes, with addresses
// (DHCP) and the way out (NAT) by it, and a port on it for each machine. Both
// are this user's, written to no disk, and tied to our connection to the bus:
// when that closes, with the last machine or with the program, they are gone.
//
// Nothing of Yore's listens on it unless the user has it so
// (folder-sharing.ts), and what else listens on this computer the machines
// cannot reach: a guard systemd starts with the bridge (yore-machines.service)
// has the kernel see to that. Without the guard there is no network.
import { closeSync, openSync } from "node:fs";
import { userInfo } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { crc32 } from "node:zlib";
import { connectDBus, systemBusAddress, type DBusConnection } from "../dbus/connection.ts";
import { list, number, properties, readProperties, text } from "../dbus/objects.ts";
import { Variant, type DBusValue } from "../dbus/wire.ts";
import { control } from "../open-files.ts";

const NM = "org.freedesktop.NetworkManager";
const ROOT = "/org/freedesktop/NetworkManager";
export const BRIDGE = "yore-machines";
const GUARD = "yore-machines.service";
const SYSTEMD = "org.freedesktop.systemd1";
const GUARD_MS = 8000;
const [UP, GONE] = [2, 4];
const TIMEOUT_MS = 20_000;
const LOOK_MS = 100;

type Settings = Readonly<Record<string, Readonly<Record<string, Variant>>>>;

const toMap = (settings: Settings) =>
  new Map<DBusValue, DBusValue>(
    Object.entries(settings).map(([group, fields]) => [group, new Map(Object.entries(fields))]),
  );

const about = (type: string, name: string, user: string) => ({
  id: new Variant("s", name),
  type: new Variant("s", type),
  "interface-name": new Variant("s", name),
  autoconnect: new Variant("b", false),
  permissions: new Variant("as", [`user:${user}:`]),
});

export const bridgeSettings = (user: string): Settings => ({
  connection: about("bridge", BRIDGE, user),
  bridge: { stp: new Variant("b", false) },
  ipv4: { method: new Variant("s", "shared") },
  ipv6: { method: new Variant("s", "disabled") },
});

export const portSettings = (name: string, user: string, uid: number): Settings => ({
  connection: {
    ...about("tun", name, user),
    controller: new Variant("s", BRIDGE),
    "port-type": new Variant("s", "bridge"),
  },
  // 2: whole Ethernet frames (TAP).
  tun: { mode: new Variant("u", 2), owner: new Variant("s", String(uid)) },
});

/** A machine's interface: the kernel takes 15 letters. */
export const portName = (id: string): string => `yore-${crc32(id).toString(16).padStart(8, "0")}`;

const [TUNSETIFF, IFF_TAP, IFF_NO_PI, IFF_VNET_HDR] = [0x4004_54ca, 0x2, 0x1000, 0x4000];

/** Opens the machine's end of `name`. With `offload` each frame has a header
 *  before it that spares QEMU's guests some sums. */
function openPort(name: string, offload: boolean): number {
  const file = openSync("/dev/net/tun", "r+");
  const request = new Uint8Array(40);
  new TextEncoder().encodeInto(name, request);
  new DataView(request.buffer).setInt16(
    16,
    IFF_TAP | IFF_NO_PI | (offload ? IFF_VNET_HDR : 0),
    true,
  );
  if (control(file, TUNSETIFF, request)) return file;
  closeSync(file);
  throw new Error(`The network port ${name} cannot be opened`);
}

/** Whether the machines' network that is there is `user`'s, not that of somebody
 *  else who runs machines on this computer. */
export async function isOwnBridge(bus: DBusConnection, user: string): Promise<boolean> {
  const call = async (path: string, member: string, iface = NM, body: readonly DBusValue[] = []) =>
    (
      await bus.call({
        destination: NM,
        path,
        interface: iface,
        member,
        signature: body.length ? "s" : "",
        body,
      })
    )[0];
  try {
    const device = text(await call(ROOT, "GetDeviceByIpIface", NM, [BRIDGE]));
    const { ActiveConnection } = await readProperties(bus, NM, device, `${NM}.Device`);
    const active = `${NM}.Connection.Active`;
    const { Connection } = await readProperties(bus, NM, text(ActiveConnection), active);
    // (NetworkManager tells nobody else what is only one user's.)
    const all = await call(text(Connection), "GetSettings", `${NM}.Settings.Connection`);
    const connection = all instanceof Map ? (all.get("connection") as DBusValue) : undefined;
    return list(properties(connection)["permissions"]).includes(`user:${user}:`);
  } catch {
    return false;
  }
}

export interface MachinePort {
  /** An open file; closed by who asked for it. */
  readonly file: number;
  release(): void;
}

export interface MachineNetwork {
  /** Rejects when this computer has no NetworkManager, or it refuses, or the
   *  guard does not come. */
  attach(id: string, options?: { readonly offload?: boolean }): Promise<MachinePort>;
}

export function createMachineNetwork(
  connect: () => Promise<DBusConnection> = () => connectDBus(systemBusAddress()),
  open: (name: string, offload: boolean) => number = openPort,
): MachineNetwork {
  let held: { bus: Promise<DBusConnection>; bridge: Promise<string>; users: number } | null = null;
  const { username, uid } = userInfo();

  /** Has `settings` made, for as long as the bus connection lasts; its object. */
  async function make(bus: DBusConnection, settings: Settings): Promise<string> {
    const [, active] = await bus.call({
      destination: NM,
      path: ROOT,
      interface: NM,
      member: "AddAndActivateConnection2",
      signature: "a{sa{sv}}ooa{sv}",
      body: [
        toMap(settings),
        "/",
        "/",
        new Map([
          ["persist", new Variant("s", "volatile")],
          ["bind-activation", new Variant("s", "dbus-client")],
        ]),
      ],
    });
    return text(active);
  }

  async function up(bus: DBusConnection, path: string): Promise<void> {
    const until = performance.now() + TIMEOUT_MS;
    for (;;) {
      // Gone altogether, it cannot be asked.
      const { State } = await readProperties(bus, NM, path, `${NM}.Connection.Active`).catch(
        () => ({ State: GONE }),
      );
      if (number(State) === UP) return;
      if (number(State) === GONE || performance.now() > until)
        throw new Error("NetworkManager could not make the machines' network (it needs dnsmasq)");
      await sleep(LOOK_MS);
    }
  }

  /** Resolves once the guard stands. */
  async function guarded(bus: DBusConnection): Promise<void> {
    const until = performance.now() + GUARD_MS;
    let state = "";
    do {
      try {
        const [unit] = await bus.call({
          destination: SYSTEMD,
          path: "/org/freedesktop/systemd1",
          interface: `${SYSTEMD}.Manager`,
          member: "LoadUnit",
          signature: "s",
          body: [GUARD],
        });
        const now = await readProperties(bus, SYSTEMD, text(unit), `${SYSTEMD}.Unit`);
        state = text(now["ActiveState"]);
      } catch {
        state = "failed";
      }
      if (state === "active") return;
      await sleep(LOOK_MS);
    } while (state !== "failed" && performance.now() < until);
    throw new Error("what keeps machines out of this computer did not start (it needs nftables)");
  }

  const leave = (network: NonNullable<typeof held>) => {
    if (--network.users > 0) return;
    if (held === network) held = null;
    network.bus.then(
      (bus) => {
        bus.close();
      },
      () => {},
    );
  };

  return {
    async attach(id, { offload = false } = {}) {
      if (!held) {
        const bus = connect();
        const bridge = bus.then((made) => make(made, bridgeSettings(username)));
        bridge.catch(() => {});
        held = { bus, bridge, users: 0 };
      }
      const network = held;
      network.users++;
      let takeDown = () => Promise.resolve<unknown>(null);
      try {
        const bridge = await network.bridge;
        const bus = await network.bus;
        const name = portName(id);
        const active = await make(bus, portSettings(name, username, uid));
        takeDown = () =>
          bus
            .call({
              destination: NM,
              path: ROOT,
              interface: NM,
              member: "DeactivateConnection",
              signature: "o",
              body: [active],
            })
            .catch(() => {});
        // A bridge is up, with its addresses, only once it has a port.
        await up(bus, active);
        await up(bus, bridge);
        await guarded(bus);
        const file = open(name, offload);
        let released = false;
        return {
          file,
          release() {
            if (released) return;
            released = true;
            void takeDown().finally(() => {
              leave(network);
            });
          },
        };
      } catch (error) {
        void takeDown().finally(() => {
          leave(network);
        });
        throw error;
      }
    },
  };
}
