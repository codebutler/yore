// The computer's Bluetooth, as BlueZ keeps it. Pairing asks the user through
// an agent of our own, which answers only for the device being paired.
import {
  BluetoothReachError,
  type BluetoothDevice,
  type BluetoothHost,
  type BluetoothKind,
  type BluetoothState,
  type PairingHelp,
  type PairingQuestion,
} from "../../bluetooth.ts";
import { openKeyboardList, type KeyboardList } from "./bluetooth-keyboards.ts";
import { DBusError, type DBusConnection } from "./dbus/connection.ts";
import {
  followObjects,
  list,
  number,
  readProperties,
  text,
  writeProperty,
  type ManagedObjects,
  type Properties,
} from "./dbus/objects.ts";
import { Variant, type DBusValue } from "./dbus/wire.ts";
import { unblockBluetooth } from "./rfkill.ts";

const BLUEZ = "org.bluez";
const ADAPTER = `${BLUEZ}.Adapter1`;
const DEVICE = `${BLUEZ}.Device1`;
const AGENTS = `${BLUEZ}.AgentManager1`;
const AGENT = "/computer/yore/BluetoothAgent";
/** How strongly each device is heard changes many times a second. */
const SETTLE_MS = 400;
/** BlueZ itself gives up before. */
const CONNECT_TIMEOUT_MS = 90_000;

/** What BlueZ makes of a device's class, by its icon name. */
const ICONS: Readonly<Record<string, BluetoothKind>> = {
  "audio-headset": "headphones",
  "audio-headphones": "headphones",
  "audio-card": "speaker",
  "input-keyboard": "keyboard",
  "input-mouse": "mouse",
  "input-gaming": "gamepad",
  "input-tablet": "tablet",
};
/** The services that say it of a device with no class: a sound output, one of
 *  LE Audio, and a keyboard or a mouse. */
const SERVICES: readonly (readonly [string, BluetoothKind])[] = [
  ["0000110b-", "speaker"],
  ["0000184e-", "headphones"],
  ["00001124-", "keyboard"],
  ["00001812-", "keyboard"],
];
const INPUTS: readonly BluetoothKind[] = ["keyboard", "mouse", "gamepad", "tablet"];
/** A keyboard is one through either of these, over classic Bluetooth and over
 *  Low Energy. */
const isTyping = (service: string) =>
  SERVICES.some(([start, what]) => what === "keyboard" && service.startsWith(start));

/** Whether a device shown as `kind` offers to type as well: anything in the
 *  room can call itself headphones. */
function alsoTypes(device: Properties, kind: BluetoothKind): boolean {
  return !INPUTS.includes(kind) && list(device["UUIDs"]).map(text).some(isTyping);
}

function kindOf(device: Properties): BluetoothKind {
  const icon = text(device["Icon"]);
  if (icon) return ICONS[icon] ?? "other";
  const services = list(device["UUIDs"]).map(text);
  return (
    SERVICES.find(([start]) => services.some((each) => each.startsWith(start)))?.[1] ?? "other"
  );
}

/** dBm as 0 (hardly heard) to 100 (beside the computer). */
const strength = (rssi: DBusValue | undefined) =>
  typeof rssi === "number" ? Math.min(100, Math.max(0, 2 * (rssi + 100))) : null;

/** The radio devices are looked for with: one that is on, else the first. */
function adapterOf(objects: ManagedObjects): string | null {
  const all = [...objects].filter(([, held]) => held[ADAPTER]).sort(([a], [b]) => (a < b ? -1 : 1));
  return (all.find(([, held]) => held[ADAPTER]?.["Powered"] === true) ?? all[0])?.[0] ?? null;
}

/** Each device and its object, by address. One known to two radios is the one
 *  that is connected, or paired. */
function devicesOf(objects: ManagedObjects): ReadonlyMap<string, [string, BluetoothDevice]> {
  const rank = (each: BluetoothDevice) => Number(each.connected) * 2 + Number(each.paired);
  const found = new Map<string, [string, BluetoothDevice]>();
  for (const [path, held] of objects) {
    const device = held[DEVICE];
    if (!device) continue;
    const id = text(device["Address"]);
    const paired = device["Paired"] === true;
    const name = text(device["Name"]);
    // One that has not said its name cannot be picked from a list.
    if (!id || (!name && !paired)) continue;
    const battery = held[`${BLUEZ}.Battery1`]?.["Percentage"];
    const each: BluetoothDevice = {
      id,
      name: text(device["Alias"]) || name || id,
      kind: kindOf(device),
      alsoTypes: alsoTypes(device, kindOf(device)),
      paired,
      connected: device["Connected"] === true,
      signal: strength(device["RSSI"]),
      battery: typeof battery === "number" ? battery : null,
    };
    const other = found.get(id);
    if (!other || rank(each) > rank(other[1])) found.set(id, [path, each]);
  }
  return found;
}

export function readBluetooth(objects: ManagedObjects): BluetoothState | null {
  const adapter = adapterOf(objects);
  if (adapter === null) return null;
  return {
    on: objects.get(adapter)?.[ADAPTER]?.["Powered"] === true,
    devices: [...devicesOf(objects).values()]
      .map(([, each]) => each)
      .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1)),
  };
}

/** The addresses of what is paired and shown as something to type or point
 *  with. What only offers it beside is asked about when it comes. */
export const pairedInputs = (state: BluetoothState): readonly string[] =>
  state.devices.filter((each) => each.paired && INPUTS.includes(each.kind)).map(({ id }) => id);

/** Whether BlueZ answered with its error `name`. */
const isError = (error: unknown, name: string): boolean =>
  error instanceof DBusError && error.code === `${BLUEZ}.Error.${name}`;

/** Why BlueZ could not, as the user is told. */
export function bluetoothFailure(error: unknown): Error {
  if (!(error instanceof DBusError))
    return error instanceof Error ? error : new Error(String(error));
  const code = error.code.replace(/^org\.bluez\.Error\./, "");
  const says = `${code} ${error.message}`;
  if (/page-timeout|host is down|no route|ConnectionAttemptFailed|abort-by-local/i.test(says))
    return new BluetoothReachError("It isn't responding. Turn it on and bring it closer.");
  if (/key-missing/i.test(says))
    return new Error("It forgot this computer. Press Forget, then connect it again.");
  if (/^Authentication(Failed|Rejected)/.test(code))
    return new Error(
      "Couldn't pair. Check the code, or hold the device's button until its light blinks.",
    );
  if (/^Authentication(Timeout|Canceled)|NoReply/.test(code))
    return new Error("It took too long to connect. Try again.");
  if (/profile-unavailable|NotAvailable|NotSupported/i.test(says))
    return new Error("This computer can't use this device.");
  if (code === "NotReady") return new Error("Bluetooth is off.");
  return new Error(error.message);
}

const rejected = () => new DBusError(`${BLUEZ}.Error.Rejected`, "The user said no");
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function openBluez(
  bus: DBusConnection,
  options: {
    readonly unblock?: () => void;
    readonly settleMs?: number;
    /** The wait before it is tried again. */
    readonly againMs?: number;
    /** Who may type and point: the display hears nobody else. */
    readonly keyboards?: Pick<KeyboardList, "add" | "remove">;
  } = {},
): BluetoothHost & { dispose(): void } {
  const {
    unblock = unblockBluetooth,
    settleMs = SETTLE_MS,
    againMs = 1000,
    keyboards = openKeyboardList(),
  } = options;
  const listeners = new Set<() => void>();
  let objects: ManagedObjects = new Map();
  let state: BluetoothState | null = null;
  let disposed = false;

  const call = (
    path: string,
    iface: string,
    member: string,
    signature = "",
    body: readonly DBusValue[] = [],
    timeout?: number,
  ) =>
    bus.call({
      destination: BLUEZ,
      path,
      interface: iface,
      member,
      signature,
      body,
      ...(timeout === undefined ? {} : { timeout }),
    });

  /** How many want devices looked for, the radio that does so for us, and how
   *  many are being connected: a radio that looks hardly gets through. */
  let lookers = 0;
  let looking: string | null = null;
  let connecting = 0;
  const lookNow = () => {
    const adapter = adapterOf(objects);
    const on = adapter !== null && objects.get(adapter)?.[ADAPTER]?.["Powered"] === true;
    // One that is off has forgotten that it was asked.
    if (!on) looking = null;
    const wanted = on && lookers > 0 && !connecting && !disposed ? adapter : null;
    if (wanted === looking) return;
    if (looking) call(looking, ADAPTER, "StopDiscovery").catch(() => {});
    looking = wanted;
    if (wanted)
      call(wanted, ADAPTER, "StartDiscovery").catch((error: unknown) => {
        console.warn("[bluetooth] devices are not looked for:", String(error));
      });
  };

  const stop = followObjects(
    bus,
    BLUEZ,
    "/",
    (next) => {
      objects = next ?? new Map();
      state = readBluetooth(objects);
      lookNow();
      for (const listener of listeners) listener();
    },
    settleMs,
  );

  const pathOf = (id: string) => {
    const path = devicesOf(objects).get(id)?.[0];
    if (!path) throw new BluetoothReachError("The device is gone.");
    return path;
  };

  /** The device being paired, who answers for it, and when that is over. */
  let pairing: {
    readonly path: string;
    readonly help: PairingHelp;
    readonly over: Promise<void>;
    /** It is shown as something to type or point with, or the user said yes. */
    mayType: boolean;
  } | null = null;
  /** The question that is open. */
  let asked: AbortController | null = null;
  const ask = (path: DBusValue | undefined, question: PairingQuestion) => {
    if (!pairing || path !== pairing.path) return Promise.reject(rejected());
    asked?.abort();
    const mine = new AbortController();
    asked = mine;
    return Promise.race([
      pairing.help.ask(question, mine.signal),
      new Promise<null>((resolve) => {
        mine.signal.addEventListener(
          "abort",
          () => {
            resolve(null);
          },
          { once: true },
        );
      }),
    ]);
  };
  const answer = async (path: DBusValue | undefined, question: PairingQuestion) => {
    const given = await ask(path, question);
    if (given === null) throw rejected();
    return given;
  };
  const show = (path: DBusValue | undefined, code: string, typed: number) => {
    ask(path, { kind: "type-there", code, typed }).catch(() => {});
  };
  const sixDigits = (value: DBusValue | undefined) => String(number(value)).padStart(6, "0");
  /** Only BlueZ asks: another program's code would pair another device. */
  const fromBluez = async (sender: string | undefined) => {
    const [owner] = await bus.call({
      destination: "org.freedesktop.DBus",
      path: "/org/freedesktop/DBus",
      interface: "org.freedesktop.DBus",
      member: "GetNameOwner",
      signature: "s",
      body: [BLUEZ],
    });
    if (!sender || text(owner) !== sender)
      throw new DBusError("org.freedesktop.DBus.Error.AccessDenied", "Only BlueZ may ask this");
  };
  const method = (
    takes: string,
    gives: string,
    run: (args: readonly DBusValue[]) => DBusValue | undefined | Promise<DBusValue | undefined>,
  ) => ({
    in: takes,
    out: gives,
    async call(args: readonly DBusValue[], { sender }: { readonly sender?: string }) {
      await fromBluez(sender);
      const given = await run(args);
      return given === undefined ? undefined : [given];
    },
  });
  /** The user allowed it by connecting the device. */
  const allow = ([path, service]: readonly DBusValue[]) => {
    if (!pairing || path !== pairing.path) throw rejected();
    if (!pairing.mayType && isTyping(text(service).toLowerCase())) throw rejected();
    return undefined;
  };
  const unserve = bus.serve(AGENT, [
    {
      name: `${BLUEZ}.Agent1`,
      methods: {
        Release: method("", "", () => undefined),
        RequestPinCode: method("o", "s", ([path]) => answer(path, { kind: "code", digits: false })),
        RequestPasskey: method("o", "u", async ([path]) => {
          const given = await answer(path, { kind: "code", digits: true });
          if (!/^\d{1,6}$/.test(given)) throw rejected();
          return Number(given);
        }),
        DisplayPinCode: method("os", "", ([path, pin]) => {
          show(path, text(pin), 0);
          return undefined;
        }),
        DisplayPasskey: method("ouq", "", ([path, passkey, typed]) => {
          show(path, sixDigits(passkey), number(typed));
          return undefined;
        }),
        RequestConfirmation: method("ou", "", async ([path, passkey]) => {
          await answer(path, { kind: "same-code", code: sixDigits(passkey) });
          return undefined;
        }),
        RequestAuthorization: method("o", "", allow),
        AuthorizeService: method("os", "", allow),
        Cancel: method("", "", () => {
          asked?.abort();
          return undefined;
        }),
      },
    },
  ]);

  /** Ends the pairing, and first what it may type: should that fail, the device
   *  is still there to say so. */
  const forget = async (path: string) => {
    const device = objects.get(path)?.[DEVICE] ?? {};
    const { Adapter: adapter, Address: address } = device;
    // One that is still there would be asked about once it is off the list.
    if (device["Connected"] === true) await call(path, DEVICE, "Disconnect").catch(() => {});
    try {
      keyboards.remove(text(address));
    } catch (error) {
      console.error("[bluetooth] it is still on the list of keyboards:", String(error));
      throw new Error("It is not forgotten: the list of keyboards cannot be written.");
    }
    await call(text(adapter), ADAPTER, "RemoveDevice", "o", [path]);
  };
  /** Takes back a pairing that was called off, as far as that goes. */
  const unpair = async (path: string) => {
    const { Adapter: adapter, Address: address } = objects.get(path)?.[DEVICE] ?? {};
    try {
      keyboards.remove(text(address));
    } catch (error) {
      console.error("[bluetooth] it is still on the list of keyboards:", String(error));
    }
    await call(text(adapter), ADAPTER, "RemoveDevice", "o", [path]).catch(() => {});
  };

  /** The user said yes to it as something to type or point with. By the
   *  address it has now: one of Low Energy tells its own as it is paired. */
  const hear = async (path: string) => {
    try {
      const device = await readProperties(bus, BLUEZ, path, DEVICE);
      keyboards.add([text(device["Address"])]);
    } catch (error) {
      // The desktop asks about it itself then.
      console.warn("[bluetooth] what may type is not remembered:", String(error));
    }
  };

  /** Pairs with a device the user was shown as `kind`. */
  const pair = async (path: string, kind: BluetoothKind, help: PairingHelp) => {
    while (pairing) {
      // One called off is over in a moment.
      if (!pairing.help.signal.aborted)
        throw new Error("Another device is connecting. Try again in a moment.");
      await pairing.over;
    }
    let done = () => {};
    pairing = {
      path,
      help,
      over: new Promise((resolve) => (done = resolve)),
      mayType: INPUTS.includes(kind),
    };
    const block = (on: boolean) =>
      writeProperty(bus, BLUEZ, path, DEVICE, "Blocked", new Variant("b", on));
    /** Asks once whether it may type, when it offers to. Meanwhile it is kept
     *  out: a keyboard over Low Energy works from the moment it is paired, and
     *  would answer for the user. It stays out when nobody answers any more. */
    const askTyping = async () => {
      const device = await readProperties(bus, BLUEZ, path, DEVICE);
      if (!pairing || pairing.mayType || !alsoTypes(device, kind)) return;
      if (device["Paired"] === true) await block(true);
      const given = await ask(path, { kind: "also-types" });
      help.signal.throwIfAborted();
      if (given === null) throw new Error("Not connected, because it wasn't allowed to type.");
      pairing.mayType = true;
      if (device["Paired"] === true) await block(false);
    };
    const cancel = () => {
      asked?.abort();
      call(path, DEVICE, "CancelPairing").catch(() => {});
    };
    let isPaired = false;
    try {
      await call("/org/bluez", AGENTS, "RegisterAgent", "os", [AGENT, "KeyboardDisplay"]).catch(
        (error: unknown) => {
          if (!isError(error, "AlreadyExists")) throw error;
        },
      );
      help.signal.throwIfAborted();
      help.signal.addEventListener("abort", cancel, { once: true });
      await askTyping();
      // As long as the user takes.
      isPaired = await call(path, DEVICE, "Pair", "", [], 0).then(
        () => true,
        (error: unknown) => {
          if (!isError(error, "AlreadyExists")) throw error;
          return false;
        },
      );
      help.signal.throwIfAborted();
      // All it offers is known only now.
      await askTyping();
      if (pairing.mayType) await hear(path);
      // It may connect by itself from now on.
      await writeProperty(bus, BLUEZ, path, DEVICE, "Trusted", new Variant("b", true));
      help.signal.throwIfAborted();
    } catch (error) {
      // Called off or turned down once it was paired: it would come back.
      if (isPaired) await unpair(path);
      throw error;
    } finally {
      help.signal.removeEventListener("abort", cancel);
      asked?.abort();
      asked = null;
      // Before the next one asks for an agent of its own.
      await call("/org/bluez", AGENTS, "UnregisterAgent", "o", [AGENT]).catch(() => {});
      pairing = null;
      done();
    }
  };
  const connect = async (path: string) => {
    for (let tries = 0; ; tries++)
      try {
        await call(path, DEVICE, "Connect", "", [], CONNECT_TIMEOUT_MS);
        return;
      } catch (error) {
        if (isError(error, "AlreadyConnected")) return;
        // One just paired may be connecting by itself.
        if (!isError(error, "InProgress") || tries === 5) throw error;
        await wait(againMs);
      }
  };

  return {
    read: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    look() {
      let mine = true;
      lookers++;
      lookNow();
      return () => {
        if (!mine) return;
        mine = false;
        lookers--;
        lookNow();
      };
    },
    async setOn(on) {
      const adapter = adapterOf(objects);
      if (adapter === null) throw new Error("This computer has no Bluetooth.");
      if (on && text(objects.get(adapter)?.[ADAPTER]?.["PowerState"]) === "off-blocked") unblock();
      const write = () =>
        writeProperty(bus, BLUEZ, adapter, ADAPTER, "Powered", new Variant("b", on));
      try {
        await write();
      } catch (error) {
        if (!on) throw bluetoothFailure(error);
        // The kernel lets the radio go a moment after it was told to.
        await wait(againMs);
        await write().catch(() => {
          throw new Error(
            "Couldn't turn Bluetooth on. Check for a switch or a key on the computer.",
          );
        });
      }
    },
    async connect(id, help) {
      const path = pathOf(id);
      const device = devicesOf(objects).get(id)?.[1];
      let isNew = false;
      connecting++;
      lookNow();
      const leave = () => {
        call(path, DEVICE, "Disconnect").catch(() => {});
      };
      try {
        help.signal.throwIfAborted();
        // One that can type is asked about until the user has said yes.
        const isTrusted = objects.get(path)?.[DEVICE]?.["Trusted"] === true;
        if (device && (!device.paired || (device.alsoTypes && !isTrusted))) {
          await pair(path, device.kind, help);
          isNew = !device.paired;
        } else if (device && INPUTS.includes(device.kind)) await hear(path);
        help.signal.throwIfAborted();
        help.signal.addEventListener("abort", leave, { once: true });
        await connect(path);
        help.signal.throwIfAborted();
      } catch (error) {
        // One the user did not want after all is not to come back by itself.
        if (isNew && help.signal.aborted) await unpair(path);
        help.signal.throwIfAborted();
        throw bluetoothFailure(error);
      } finally {
        help.signal.removeEventListener("abort", leave);
        connecting--;
        lookNow();
      }
    },
    async disconnect(id) {
      await call(pathOf(id), DEVICE, "Disconnect").catch((error: unknown) => {
        throw bluetoothFailure(error);
      });
    },
    async forget(id) {
      await forget(pathOf(id)).catch((error: unknown) => {
        throw bluetoothFailure(error);
      });
    },
    dispose() {
      disposed = true;
      lookNow();
      stop();
      unserve();
      listeners.clear();
    },
  };
}
