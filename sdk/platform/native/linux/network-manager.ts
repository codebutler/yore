// The computer's network, as NetworkManager keeps it.
import {
  WifiPasswordError,
  type NetworkDevice,
  type SystemNetworkHost,
  type SystemNetworkState,
  type WifiNetwork,
} from "../../system-network.ts";
import type { DBusConnection } from "./dbus/connection.ts";
import {
  followObjects,
  list,
  number,
  properties,
  text,
  writeProperty,
  type ManagedObjects,
} from "./dbus/objects.ts";
import { Variant, type DBusValue } from "./dbus/wire.ts";

const NM = "org.freedesktop.NetworkManager";
const ROOT = "/org/freedesktop/NetworkManager";
const SETTING = `${NM}.Settings.Connection`;
const JOIN_TIMEOUT_MS = 45_000;

const KINDS: Readonly<Record<number, NetworkDevice["kind"]>> = { 1: "ethernet", 2: "wifi" };
/** The device types nobody plugs in or joins: loopback, bridges, tunnels,
 *  Wi-Fi Direct. */
const HIDDEN = new Set([13, 14, 16, 17, 19, 20, 30, 32]);
/** A radio that is itself the access point (a hotspot): it joins nothing. */
const HOTSPOT = 3;

/** A connection's state (`Connection.Active`). */
const [UP, DOWN] = [2, 4];
/** Why a device failed, when it is the password: there was none (7), or the
 *  access point refused what it got (8, 9). */
const NO_PASSWORD: ReadonlySet<number> = new Set([7, 8, 9]);
const WHY_MS = 200;

const stateOf = (state: number): NetworkDevice["state"] =>
  state === 100
    ? "connected"
    : state >= 40 && state < 100
      ? "connecting"
      : state >= 30
        ? "disconnected"
        : "unavailable";

const ssid = (value: DBusValue | undefined) =>
  value instanceof Uint8Array ? new TextDecoder().decode(value) : "";
/** Whether an access point lets in only who has a key. */
const isSecure = (point: Readonly<Record<string, DBusValue | undefined>> | undefined) =>
  (number(point?.["Flags"]) & 1) !== 0 ||
  number(point?.["WpaFlags"]) !== 0 ||
  number(point?.["RsnFlags"]) !== 0;
const addressesOf = (value: DBusValue | undefined) => list(value).map(properties);

/** A saved connection: its object, and the Wi-Fi network it is for. */
export interface SavedConnection {
  readonly path: string;
  readonly wifi: string;
}

export function readNetwork(
  objects: ManagedObjects,
  saved: readonly SavedConnection[],
): SystemNetworkState | null {
  const manager = objects.get(ROOT)?.[NM];
  if (!manager) return null;
  const devices: NetworkDevice[] = [];
  const networks = new Map<string, WifiNetwork>();
  let hasWifi = false;
  for (const held of objects.values()) {
    const device = held[`${NM}.Device`];
    if (!device || HIDDEN.has(number(device["DeviceType"]))) continue;
    const kind = KINDS[number(device["DeviceType"])] ?? "other";
    const ip = objects.get(text(device["Ip4Config"]))?.[`${NM}.IP4Config`] ?? {};
    const active = objects.get(text(device["ActiveConnection"]))?.[`${NM}.Connection.Active`];
    devices.push({
      name: text(device["Interface"]),
      kind,
      state: stateOf(number(device["State"])),
      connection: text(active?.["Id"]),
      addresses: addressesOf(ip["AddressData"]).map(
        (each) => `${text(each["address"])}/${String(number(each["prefix"]))}`,
      ),
      gateway: text(ip["Gateway"]),
      dns: addressesOf(ip["NameserverData"]).map((each) => text(each["address"])),
      hardware: text(device["HwAddress"]),
    });
    const radio = held[`${NM}.Device.Wireless`];
    if (!radio) continue;
    hasWifi = true;
    if (number(radio["Mode"]) === HOTSPOT) continue;
    for (const path of list(radio["AccessPoints"]).map(text)) {
      const point = objects.get(path)?.[`${NM}.AccessPoint`];
      const name = ssid(point?.["Ssid"]);
      // One that does not say its name cannot be picked from a list.
      if (!point || !name) continue;
      const before = networks.get(name);
      networks.set(name, {
        name,
        strength: Math.max(before?.strength ?? 0, number(point["Strength"])),
        // Anybody can offer an open one of the same name.
        secure: before?.secure === true || isSecure(point),
        active: before?.active === true || radio["ActiveAccessPoint"] === path,
        known: saved.some((each) => each.wifi === name),
      });
    }
  }
  const state = number(manager["State"]);
  return {
    reach: state >= 70 ? "full" : state >= 50 ? "limited" : state === 40 ? "connecting" : "none",
    devices: devices.sort((a, b) => a.name.localeCompare(b.name)),
    wifi: hasWifi
      ? {
          on: manager["WirelessEnabled"] === true,
          networks: [...networks.values()].sort(
            (a, b) =>
              Number(b.active) - Number(a.active) ||
              b.strength - a.strength ||
              a.name.localeCompare(b.name),
          ),
          remembered: [...new Set(saved.map((each) => each.wifi).filter(Boolean))].sort((a, b) =>
            a.localeCompare(b),
          ),
        }
      : null,
  };
}

type Settings = Map<DBusValue, DBusValue>;

/** Connection `saved` with another password, to be added beside it: what else
 *  the user set for it (addresses, DNS, a proxy) stays. How it is secured is
 *  read anew from the access point. */
export function withPassword(saved: DBusValue | undefined, password: string): Settings {
  const settings: Settings = new Map(
    saved instanceof Map ? (saved as ReadonlyMap<DBusValue, DBusValue>) : [],
  );
  settings.delete("802-1x");
  const about = settings.get("connection");
  if (about instanceof Map) {
    const own = new Map(about as ReadonlyMap<DBusValue, DBusValue>);
    // Its own identity and past.
    for (const key of ["uuid", "timestamp"]) own.delete(key);
    settings.set("connection", own);
  }
  settings.set("802-11-wireless-security", new Map([["psk", new Variant("s", password)]]));
  return settings;
}

export function openNetworkManager(bus: DBusConnection): SystemNetworkHost & { dispose(): void } {
  const listeners = new Set<() => void>();
  let objects: ManagedObjects = new Map();
  let state: SystemNetworkState | null = null;
  const saved = new Map<string, SavedConnection>();

  const call = (
    path: string,
    iface: string,
    member: string,
    signature = "",
    body: readonly DBusValue[] = [],
  ) => bus.call({ destination: NM, path, interface: iface, member, signature, body });

  /** Which Wi-Fi network each saved connection is for: asked once. */
  const readSaved = async () => {
    for (const path of saved.keys()) if (!objects.get(path)?.[SETTING]) saved.delete(path);
    await Promise.all(
      [...objects].map(async ([path, held]) => {
        if (!held[SETTING] || saved.has(path)) return;
        try {
          const [settings] = await call(path, SETTING, "GetSettings");
          const groups = settings instanceof Map ? settings : new Map<DBusValue, DBusValue>();
          const wifi = properties(groups.get("802-11-wireless") as DBusValue | undefined);
          // One this computer offers itself (a hotspot) is none it joins.
          saved.set(path, { path, wifi: text(wifi["mode"]) === "ap" ? "" : ssid(wifi["ssid"]) });
        } catch {
          // Another user's, or just removed.
        }
      }),
    );
  };
  const stop = followObjects(bus, NM, "/org/freedesktop", (next) => {
    objects = next ?? new Map();
    void readSaved().then(() => {
      state = readNetwork(objects, [...saved.values()]);
      for (const listener of listeners) listener();
    });
  });

  const devicePath = (
    matches: (
      device: Readonly<Record<string, DBusValue | undefined>>,
      radio: Readonly<Record<string, DBusValue | undefined>> | undefined,
    ) => boolean,
  ) => {
    for (const [path, held] of objects) {
      const device = held[`${NM}.Device`];
      if (device && matches(device, held[`${NM}.Device.Wireless`])) return path;
    }
    throw new Error("This network device is no longer connected.");
  };
  const radio = () =>
    devicePath((_device, wireless) => !!wireless && number(wireless["Mode"]) !== HOTSPOT);

  /** Follows a connection that is about to be started on `device`: told which
   *  it is (`of`), it resolves once that one is up, and rejects when it goes
   *  down or is called off. The radio alone does not say whose state it is:
   *  another program may start another connection meanwhile. */
  const follow = (device: string, calledOff?: AbortSignal) => {
    let resolve = () => {};
    let reject = (_error: Error) => {};
    const promise = new Promise<void>((done, failed) => {
      resolve = done;
      reject = failed;
    });
    // Heard by `of`: the call that starts it may be what fails.
    promise.catch(() => {});
    let own: string | null = null;
    /** Each connection's state and why, also from before its name is known. */
    const states = new Map<string, readonly number[]>();
    let began = false;
    /** Why the device failed, since this one began. */
    let failure = 0;
    let why: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      const [now = 0, reason = 0] = (own === null ? undefined : states.get(own)) ?? [];
      if (now === UP) resolve();
      if (now !== DOWN) return;
      const down = () => {
        reject(
          NO_PASSWORD.has(failure) || reason === 9 || reason === 10
            ? new WifiPasswordError("Wrong password. Try again.")
            : new Error("Couldn’t connect. Try again."),
        );
      };
      // The device says why, a moment before or after.
      if (failure) down();
      else why ??= setTimeout(down, WHY_MS);
    };
    const stops = [
      bus.subscribe(
        { sender: NM, interface: `${NM}.Connection.Active`, member: "StateChanged" },
        ({ path = "", body = [] }) => {
          states.set(path, body.map(number));
          check();
        },
      ),
      bus.subscribe(
        { sender: NM, path: device, interface: `${NM}.Device`, member: "StateChanged" },
        ({ body = [] }) => {
          const [now, , reason = 0] = body.map(number);
          if (now === 40) {
            // Another took its place: what comes now is not about this one.
            if (why) reject(new Error("Couldn’t connect. Try again."));
            [began, failure] = [true, 0];
          }
          if (now === 120 && began) failure = reason;
          check();
        },
      ),
    ];
    const stopped = () => {
      reject(calledOff?.reason instanceof Error ? calledOff.reason : new Error("Called off"));
    };
    calledOff?.addEventListener("abort", stopped, { once: true });
    const timer = setTimeout(() => {
      reject(new Error("It took too long to connect. Try again."));
    }, JOIN_TIMEOUT_MS);
    const stop = () => {
      clearTimeout(timer);
      clearTimeout(why);
      calledOff?.removeEventListener("abort", stopped);
      for (const each of stops) each();
    };
    return {
      stop,
      /** Called off, it is taken down. */
      async of(active: DBusValue | undefined) {
        own = text(active);
        check();
        try {
          await promise;
        } catch (error) {
          if (calledOff?.aborted)
            await call(ROOT, NM, "DeactivateConnection", "o", [own]).catch(() => {});
          throw error;
        }
      },
    };
  };

  return {
    read: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    scan() {
      if (!state?.wifi?.on) return;
      // It refuses one asked for too soon after the last.
      call(radio(), `${NM}.Device.Wireless`, "RequestScan", "a{sv}", [new Map()]).catch(() => {});
    },
    setWifi: (on) => writeProperty(bus, NM, ROOT, NM, "WirelessEnabled", new Variant("b", on)),
    async join(network, { password, byItself, calledOff } = {}) {
      calledOff?.throwIfAborted();
      const device = radio();
      const pointAt = (path: string) => objects.get(path)?.[`${NM}.AccessPoint`];
      const points = list(objects.get(device)?.[`${NM}.Device.Wireless`]?.["AccessPoints"])
        .map(text)
        .filter((path) => ssid(pointAt(path)?.["Ssid"]) === network);
      const point = points.find((path) => isSecure(pointAt(path))) ?? points[0] ?? "/";
      const known = [...saved.values()].find((each) => each.wifi === network);
      const started = follow(device, calledOff);
      try {
        if (known && password === undefined) {
          const [active] = await call(ROOT, NM, "ActivateConnection", "ooo", [
            known.path,
            device,
            point,
          ]);
          await started.of(active);
          return;
        }
        // One that cannot be read is no reason not to join.
        const [kept] = known ? await call(known.path, SETTING, "GetSettings").catch(() => []) : [];
        const add = (settings: Settings) =>
          call(ROOT, NM, "AddAndActivateConnection", "a{sa{sv}}oo", [settings, device, point]);
        const own = (saved: DBusValue | undefined) => {
          const settings: Settings =
            password === undefined ? new Map() : withPassword(saved, password);
          // A new open one is not joined again without being asked for: anybody
          // can offer one of its name.
          const again = byItself ?? (known || password !== undefined ? undefined : false);
          if (again === undefined) return settings;
          const about = settings.get("connection");
          return settings.set(
            "connection",
            new Map<DBusValue, DBusValue>(about instanceof Map ? about : []).set(
              "autoconnect",
              new Variant("b", again),
            ),
          );
        };
        const [made, active] =
          kept instanceof Map && password !== undefined
            ? // Settings it does not take back are not worth a network that
              // cannot be joined.
              await add(own(kept)).catch(() => add(own(undefined)))
            : await add(own(undefined));
        try {
          await started.of(active);
        } catch (error) {
          // Kept, it would be tried again with the same wrong password.
          await call(text(made), SETTING, "Delete").catch(() => {});
          throw error;
        }
        // Only now: a wrong password would have lost it.
        if (known)
          await call(known.path, SETTING, "Delete").catch((error: unknown) => {
            console.warn(
              `[network] the old connection to ${JSON.stringify(network)} stays:`,
              String(error),
            );
          });
      } finally {
        started.stop();
      }
    },
    async setConnected(name, connected) {
      const device = devicePath((each) => each["Interface"] === name);
      if (connected) await call(ROOT, NM, "ActivateConnection", "ooo", ["/", device, "/"]);
      else await call(device, `${NM}.Device`, "Disconnect");
    },
    async forget(network) {
      for (const each of saved.values())
        if (each.wifi === network) await call(each.path, SETTING, "Delete");
    },
    dispose() {
      stop();
      listeners.clear();
    },
  };
}
