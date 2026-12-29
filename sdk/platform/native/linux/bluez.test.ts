import { afterEach, expect, test } from "bun:test";
import { BluetoothReachError, type PairingQuestion } from "../../bluetooth.ts";
import { openBluez, pairedInputs } from "./bluez.ts";
import { DBusError, type DBusConnection } from "./dbus/connection.ts";
import { createMemoryBus, serveManaged } from "./dbus/memory-bus.ts";
import type { DBusValue } from "./dbus/wire.ts";

const RADIO = "/org/bluez/hci0";
const ADAPTER = "org.bluez.Adapter1";
const DEVICE = "org.bluez.Device1";
const BUDS = "38:18:4C:AA:BB:CC";
const pathOf = (id: string) => `${RADIO}/dev_${id.replaceAll(":", "_")}`;
const failed = (name: string, message = name) => new DBusError(`org.bluez.Error.${name}`, message);

const closes: Array<() => void> = [];
afterEach(() => {
  for (const close of closes.splice(0)) close();
});

/** bluetoothd with one radio, which writes down what it is asked. */
async function bluetoothd(options: { powered?: boolean; blocked?: boolean } = {}) {
  const memory = createMemoryBus();
  const daemon = memory.connect();
  const said: string[] = [];
  let agent = "";
  const objects = serveManaged(daemon, "/");
  const nothing = (member: string, run: (args: readonly DBusValue[]) => void = () => {}) => ({
    in: "",
    out: "",
    call(args: readonly DBusValue[]) {
      said.push(member);
      run(args);
      return undefined;
    },
  });
  daemon.serve("/org/bluez", [
    {
      name: "org.bluez.AgentManager1",
      methods: {
        RegisterAgent: {
          ...nothing("RegisterAgent"),
          in: "os",
          call: (_args, { sender }) => {
            agent = sender ?? "";
            return undefined;
          },
        },
        UnregisterAgent: { in: "o", out: "", call: () => undefined },
      },
    },
  ]);
  objects.add(
    RADIO,
    {
      [ADAPTER]: {
        Powered: ["b", options.powered ?? true],
        PowerState: ["s", options.blocked ? "off-blocked" : "on"],
      },
    },
    {
      [ADAPTER]: {
        StartDiscovery: nothing("StartDiscovery"),
        StopDiscovery: nothing("StopDiscovery"),
        RemoveDevice: {
          ...nothing("RemoveDevice", ([path]) => {
            objects.remove(path as string);
          }),
          in: "o",
        },
      },
    },
  );
  await daemon.own("org.bluez");
  /** Asks the agent of whoever registered one, as `from`. */
  const askAgent = async (
    member: string,
    signature: string,
    body: readonly DBusValue[],
    from: DBusConnection = daemon,
  ) => {
    const [given] = await from.call({
      destination: agent,
      path: "/computer/yore/BluetoothAgent",
      interface: "org.bluez.Agent1",
      member,
      signature,
      body,
    });
    return given;
  };
  const device = (
    id: string,
    values: Record<string, readonly [string, DBusValue]>,
    behaves: { pair?: () => Promise<void>; connect?: () => Promise<void> } = {},
  ) => {
    const path = pathOf(id);
    let calledOff: (() => void) | null = null;
    const held = {
      Address: ["s", id],
      Adapter: ["o", RADIO],
      Paired: ["b", false],
      Connected: ["b", false],
      Trusted: ["b", false],
      Blocked: ["b", false],
      ...values,
    } as const;
    objects.add(
      path,
      { [DEVICE]: held },
      {
        [DEVICE]: {
          Pair: {
            in: "",
            out: "",
            async call() {
              said.push("Pair");
              await Promise.race([
                behaves.pair?.(),
                new Promise<never>((_, reject) => {
                  calledOff = () => {
                    reject(failed("AuthenticationCanceled"));
                  };
                }),
              ]);
              objects.set(path, DEVICE, "Paired", ["b", true]);
              return undefined;
            },
          },
          CancelPairing: nothing("CancelPairing", () => calledOff?.()),
          Connect: {
            in: "",
            out: "",
            async call() {
              said.push("Connect");
              await behaves.connect?.();
              objects.set(path, DEVICE, "Connected", ["b", true]);
              return undefined;
            },
          },
          Disconnect: nothing("Disconnect", () => {
            objects.set(path, DEVICE, "Connected", ["b", false]);
          }),
        },
      },
    );
    return path;
  };
  let unblocked = 0;
  /** What the display is told to hear. */
  const heard = new Set<string>();
  const list = { full: false };
  const bluetooth = openBluez(memory.connect(), {
    settleMs: 1,
    againMs: 1,
    unblock: () => unblocked++,
    keyboards: {
      add(addresses) {
        for (const each of addresses) heard.add(each);
      },
      remove(address) {
        if (list.full) throw new Error("ENOSPC: no space left on device");
        heard.delete(address);
      },
    },
  });
  closes.push(() => {
    bluetooth.dispose();
  });
  // Several of its waits, one after the other, on a busy computer too.
  const settle = () => Bun.sleep(60);
  await settle();
  const known = (id: string) => bluetooth.read()?.devices.find((each) => each.id === id);
  return {
    memory,
    objects,
    said,
    askAgent,
    device,
    bluetooth,
    settle,
    known,
    heard,
    list,
    unblocked: () => unblocked,
  };
}

const HEADSET = {
  Name: ["s", "Field Buds"],
  Alias: ["s", "Field Buds"],
  Icon: ["s", "audio-headset"],
} as const;
const KEYS = {
  Name: ["s", "Travel"],
  Alias: ["s", "Travel"],
  Icon: ["s", "input-keyboard"],
} as const;
/** Nothing that needs an answer is asked. */
const quietly = () => ({
  signal: new AbortController().signal,
  ask: () => Promise.reject(new Error("nothing is to be asked")),
});

test("devices are read with how they are heard, and those with no name are left out", async () => {
  const { objects, device, settle, bluetooth, known } = await bluetoothd();
  const path = device(BUDS, { ...HEADSET, RSSI: ["n", -60] });
  device("AA:00:00:00:00:01", { Alias: ["s", "AA-00-00-00-00-01"] });
  device("AA:00:00:00:00:02", {
    Name: ["s", "Slim Mouse"],
    UUIDs: ["as", ["00001812-0000-1000-8000-00805f9b34fb"]],
  });
  await settle();
  expect(bluetooth.read()).toEqual({
    on: true,
    devices: [
      {
        id: BUDS,
        name: "Field Buds",
        kind: "headphones",
        alsoTypes: false,
        paired: false,
        connected: false,
        signal: 80,
        battery: null,
      },
      {
        id: "AA:00:00:00:00:02",
        name: "Slim Mouse",
        kind: "keyboard",
        alsoTypes: false,
        paired: false,
        connected: false,
        signal: null,
        battery: null,
      },
    ],
  });
  objects.set(path, DEVICE, "RSSI", null);
  await settle();
  expect(known(BUDS)?.signal).toBeNull();
});

test("a computer without a radio has no Bluetooth", async () => {
  const { objects, settle, bluetooth } = await bluetoothd();
  objects.remove(RADIO);
  await settle();
  expect(bluetooth.read()).toBeNull();
});

test("a new device is paired, trusted and connected, and not looked for meanwhile", async () => {
  const { objects, device, said, settle, bluetooth, askAgent, known } = await bluetoothd();
  const path = device(BUDS, HEADSET, {
    pair: async () => {
      await askAgent("RequestAuthorization", "o", [path]);
    },
  });
  await settle();
  const stop = bluetooth.look();
  await bluetooth.connect(BUDS, quietly());
  await settle();
  expect(said).toEqual(["StartDiscovery", "StopDiscovery", "Pair", "Connect", "StartDiscovery"]);
  expect(objects.get(path, DEVICE, "Trusted")).toBe(true);
  expect(known(BUDS)).toMatchObject({ paired: true, connected: true });
  stop();
  await settle();
  expect(said.at(-1)).toBe("StopDiscovery");
});

test("a keyboard's code is shown, with how much of it is typed", async () => {
  const { device, settle, bluetooth, askAgent, heard, list, known } = await bluetoothd();
  const id = "11:22:33:44:55:66";
  const path = device(id, KEYS, {
    pair: async () => {
      await askAgent("DisplayPasskey", "ouq", [path, 8206, 0]);
      await askAgent("DisplayPasskey", "ouq", [path, 8206, 2]);
    },
  });
  await settle();
  const shown: PairingQuestion[] = [];
  const overs: AbortSignal[] = [];
  await bluetooth.connect(id, {
    signal: new AbortController().signal,
    ask(question, over) {
      shown.push(question);
      overs.push(over);
      return new Promise(() => {});
    },
  });
  expect(shown).toEqual([
    { kind: "type-there", code: "008206", typed: 0 },
    { kind: "type-there", code: "008206", typed: 2 },
  ]);
  expect(overs.map((over) => over.aborted)).toEqual([true, true]);
  // It was picked as a keyboard, so the display hears it.
  expect([...heard]).toEqual([id]);
  // One that would still be heard is not gone, and the user is told.
  await settle();
  list.full = true;
  const failure = await bluetooth.forget(id).then(
    () => null,
    (error: unknown) => String(error),
  );
  expect(failure).toContain("the list of keyboards cannot be written");
  expect(known(id)).toMatchObject({ paired: true });
  list.full = false;
  await bluetooth.forget(id);
  await settle();
  expect([[...heard], known(id)]).toEqual([[], undefined]);
});

test("the user says whether the codes are the same, and types one a device came with", async () => {
  const { device, settle, bluetooth, askAgent, said } = await bluetoothd();
  let typed: DBusValue | undefined;
  const path = device(BUDS, HEADSET, {
    pair: async () => {
      typed = await askAgent("RequestPasskey", "o", [path]);
      await askAgent("RequestConfirmation", "ou", [path, 42]).catch(() => {
        throw failed("AuthenticationRejected");
      });
    },
  });
  await settle();
  const connect = (same: string | null) => {
    const asked: PairingQuestion[] = [];
    return bluetooth
      .connect(BUDS, {
        signal: new AbortController().signal,
        ask(question) {
          asked.push(question);
          return Promise.resolve(question.kind === "code" ? "1234" : same);
        },
      })
      .then(() => asked);
  };
  expect(await connect(null).catch(String)).toContain("Couldn't pair");
  expect(said).not.toContain("Connect");
  expect(await connect("")).toEqual([
    { kind: "code", digits: true },
    { kind: "same-code", code: "000042" },
  ]);
  expect(typed).toBe(1234);
});

test("only BlueZ is answered, and only about the device being paired", async () => {
  const { memory, device, settle, bluetooth, askAgent } = await bluetoothd();
  const refused: string[] = [];
  const path = device(BUDS, HEADSET, {
    pair: async () => {
      const other = memory.connect();
      for (const [from, about] of [
        [other, path],
        [undefined, pathOf("66:66:66:66:66:66")],
      ] as const)
        await askAgent("RequestAuthorization", "o", [about], from).catch((error: unknown) => {
          refused.push((error as DBusError).code);
        });
    },
  });
  await settle();
  await bluetooth.connect(BUDS, quietly());
  expect(refused).toEqual(["org.freedesktop.DBus.Error.AccessDenied", "org.bluez.Error.Rejected"]);
});

test("a pairing that is called off stays that way", async () => {
  const { device, settle, bluetooth, said, known } = await bluetoothd();
  device(BUDS, HEADSET, { pair: () => new Promise(() => {}) });
  await settle();
  const calledOff = new AbortController();
  const done = bluetooth.connect(BUDS, { ...quietly(), signal: calledOff.signal });
  await settle();
  calledOff.abort();
  expect(await done.catch((error: unknown) => (error as Error).name)).toBe("AbortError");
  expect(said).toEqual(["Pair", "CancelPairing"]);
  expect(known(BUDS)?.paired).toBe(false);
});

test("one that does not answer is out of reach, and one already on its way is waited for", async () => {
  const { device, settle, bluetooth, said } = await bluetoothd();
  const paired = { ...HEADSET, Paired: ["b", true] } as const;
  const answers = [
    failed("Failed", "br-connection-page-timeout"),
    failed("InProgress"),
    failed("AlreadyConnected"),
  ];
  device(BUDS, paired, {
    connect: () => {
      const next = answers.shift();
      return next ? Promise.reject(next) : Promise.resolve();
    },
  });
  await settle();
  expect(await bluetooth.connect(BUDS, quietly()).catch((error: unknown) => error)).toBeInstanceOf(
    BluetoothReachError,
  );
  await bluetooth.connect(BUDS, quietly());
  expect(said).toEqual(["Connect", "Connect", "Connect"]);
});

test("one from before is heard once it is picked, and what only offers to type is not listed", async () => {
  const { device, settle, bluetooth, heard } = await bluetoothd();
  const id = "11:22:33:44:55:66";
  device(id, { ...KEYS, Paired: ["b", true] });
  device(BUDS, {
    ...HEADSET,
    Paired: ["b", true],
    UUIDs: ["as", ["00001124-0000-1000-8000-00805f9b34fb"]],
  });
  await settle();
  const state = bluetooth.read();
  expect(state && pairedInputs(state)).toEqual([id]);
  await bluetooth.connect(id, quietly());
  expect([...heard]).toEqual([id]);
});

test("a device is disconnected, and forgotten", async () => {
  const { device, settle, bluetooth, known } = await bluetoothd();
  device(BUDS, { ...HEADSET, Paired: ["b", true], Connected: ["b", true] });
  await settle();
  await bluetooth.disconnect(BUDS);
  await settle();
  expect(known(BUDS)?.connected).toBe(false);
  await bluetooth.forget(BUDS);
  await settle();
  expect(known(BUDS)).toBeUndefined();
});

test("the radio is let go of by the kernel first where it was held", async () => {
  const held = await bluetoothd({ powered: false, blocked: true });
  await held.bluetooth.setOn(true);
  await held.settle();
  expect([held.bluetooth.read()?.on, held.unblocked()]).toEqual([true, 1]);
  const free = await bluetoothd();
  await free.bluetooth.setOn(false);
  await free.settle();
  expect([free.bluetooth.read()?.on, free.unblocked()]).toEqual([false, 0]);
});

test("one called off once it is paired is forgotten again", async () => {
  const { objects, device, settle, bluetooth, said } = await bluetoothd();
  for (const last of ["Pair", "Connect"]) {
    said.length = 0;
    const calledOff = new AbortController();
    const abort = () => {
      calledOff.abort();
      return Promise.resolve();
    };
    const path = device(BUDS, HEADSET, last === "Pair" ? { pair: abort } : { connect: abort });
    await settle();
    const done = bluetooth.connect(BUDS, { ...quietly(), signal: calledOff.signal });
    expect(await done.catch((error: unknown) => (error as Error).name)).toBe("AbortError");
    expect(said.at(-1)).toBe("RemoveDevice");
    expect(said.includes("Connect")).toBe(last === "Connect");
    expect(objects.get(path, DEVICE, "Paired")).toBeUndefined();
    await settle();
  }
});

test("headphones that can also type are used only when the user says so", async () => {
  const { objects, device, settle, bluetooth, said, known, heard } = await bluetoothd();
  const add = () =>
    device(
      BUDS,
      { ...HEADSET, UUIDs: ["as", []] },
      {
        // It says so only once it is paired.
        pair: () => {
          objects.set(pathOf(BUDS), DEVICE, "UUIDs", [
            "as",
            ["0000110b-0000-1000-8000-00805f9b34fb", "00001124-0000-1000-8000-00805f9b34fb"],
          ]);
          return Promise.resolve();
        },
      },
    );
  const asked: PairingQuestion[] = [];
  const connect = (given: string | null) =>
    bluetooth.connect(BUDS, {
      signal: new AbortController().signal,
      ask(question) {
        asked.push(question);
        expect(objects.get(pathOf(BUDS), DEVICE, "Trusted")).toBe(false);
        return Promise.resolve(given);
      },
    });
  add();
  await settle();
  expect(await connect(null).catch(String)).toContain("wasn't allowed to type");
  expect(said).toEqual(["Pair", "RemoveDevice"]);
  add();
  await settle();
  // Nobody answers, and then it is called off.
  const calledOff = new AbortController();
  const waits = bluetooth
    .connect(BUDS, { signal: calledOff.signal, ask: () => new Promise(() => {}) })
    .catch((error: unknown) => (error as Error).name);
  await settle();
  calledOff.abort();
  expect(await waits).toBe("AbortError");
  expect(said.slice(-3)).toEqual(["Pair", "CancelPairing", "RemoveDevice"]);
  add();
  await settle();
  expect([...heard]).toEqual([]);
  await connect("");
  await settle();
  expect(asked).toEqual([{ kind: "also-types" }, { kind: "also-types" }]);
  expect(known(BUDS)).toMatchObject({ kind: "headphones", alsoTypes: true, connected: true });
  expect([...heard]).toEqual([BUDS]);
});

const TYPES = "00001124-0000-1000-8000-00805f9b34fb";
const TYPES_LE = "00001812-0000-1000-8000-00805f9b34fb";
const SOUNDS = "0000110b-0000-1000-8000-00805f9b34fb";

test("nothing can type before the user has said that it may", async () => {
  const { objects, device, settle, bluetooth, said, askAgent } = await bluetoothd();
  const uses = (service: string) =>
    askAgent("AuthorizeService", "os", [pathOf(BUDS), service]).then(
      () => "used",
      () => "refused",
    );
  const isBlocked = () => objects.get(pathOf(BUDS), DEVICE, "Blocked");
  const services = ["as", [SOUNDS, TYPES_LE]] as const;
  const seen: unknown[] = [];
  const look = async () => {
    seen.push([await uses(TYPES), await uses(TYPES_LE), await uses(SOUNDS), isBlocked()]);
  };
  const help = (given: string | null) => ({
    signal: new AbortController().signal,
    async ask() {
      await look();
      return given;
    },
  });
  // What it offers is known only once it is paired: it is kept out meanwhile.
  device(
    BUDS,
    { ...HEADSET, UUIDs: ["as", []] },
    {
      pair: async () => {
        await look();
        objects.set(pathOf(BUDS), DEVICE, "UUIDs", services);
      },
      connect: look,
    },
  );
  await settle();
  await bluetooth.connect(BUDS, help(""));
  const before = ["refused", "refused", "used"];
  expect(seen).toEqual([
    [...before, false],
    [...before, true],
    // Its connection is made after the pairing, and BlueZ asks no more.
    ["refused", "refused", "refused", false],
  ]);
  // One that says so at once is asked about before anything is done.
  await bluetooth.forget(BUDS);
  said.length = 0;
  device(BUDS, { ...HEADSET, UUIDs: services }, { pair: look });
  await settle();
  seen.length = 0;
  expect(await bluetooth.connect(BUDS, help(null)).catch(String)).toContain("allowed to type");
  expect([seen, said]).toEqual([[[...before, false]], []]);
  seen.length = 0;
  await bluetooth.connect(BUDS, help(""));
  expect(seen).toEqual([
    [...before, false],
    ["used", "used", "used", false],
  ]);
});

test("one that was paired and never said yes to is kept out until it is", async () => {
  const { objects, device, settle, bluetooth, known } = await bluetoothd();
  const isBlocked = () => objects.get(pathOf(BUDS), DEVICE, "Blocked");
  device(BUDS, { ...HEADSET, Paired: ["b", true], UUIDs: ["as", [TYPES_LE]] });
  await settle();
  const connect = (given: string | null) =>
    bluetooth.connect(BUDS, {
      signal: new AbortController().signal,
      ask() {
        expect(isBlocked()).toBe(true);
        return Promise.resolve(given);
      },
    });
  expect(await connect(null).catch(String)).toContain("allowed to type");
  expect(isBlocked()).toBe(true);
  await connect("");
  await settle();
  expect(isBlocked()).toBe(false);
  expect(known(BUDS)?.connected).toBe(true);
});

test("one called off gives way to the next at once", async () => {
  const { device, settle, bluetooth, known } = await bluetoothd();
  const id = "11:22:33:44:55:66";
  device(BUDS, HEADSET, { pair: () => new Promise(() => {}) });
  device(id, KEYS);
  await settle();
  const calledOff = new AbortController();
  const first = bluetooth.connect(BUDS, { ...quietly(), signal: calledOff.signal }).catch(String);
  await settle();
  expect(await bluetooth.connect(id, quietly()).catch(String)).toContain(
    "Another device is connecting",
  );
  calledOff.abort();
  await bluetooth.connect(id, quietly());
  await first;
  await settle();
  expect(known(id)?.connected).toBe(true);
});
