import { afterEach, expect, test } from "bun:test";
import {
  bindBluetoothHost,
  BluetoothReachError,
  type BluetoothDevice,
  type BluetoothState,
  type PairingHelp,
} from "../platform/bluetooth.ts";
import { bindComputersHost, type ComputersState } from "../platform/computers.ts";
import { bindFileServersHost, type FoundServer } from "../platform/file-servers.ts";
import { bindInputDevicesHost } from "../platform/input-devices.ts";
import { bindPrintingHost, type Printer, type PrintingState } from "../platform/printing.ts";
import {
  bindSystemNetworkHost,
  WifiPasswordError,
  type SystemNetworkState,
} from "../platform/system-network.ts";
import { bindSystemSoundHost, type SoundDevice } from "../platform/system-sound.ts";
import { openNearby, plainName, type NearbyKindId } from "./nearby.ts";

const undo: Array<() => void> = [];
afterEach(() => {
  for (const each of undo.splice(0).reverse()) each();
});

/** Something a host reads, which the test changes. */
function followed<T>(value: T) {
  const listeners = new Set<() => void>();
  return {
    read: () => value,
    set(next: T) {
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const BUDS = "38:18:4C:AA:BB:CC";
const buds: BluetoothDevice = {
  id: BUDS,
  name: "Field Buds",
  kind: "headphones",
  alsoTypes: false,
  paired: false,
  connected: false,
  signal: 80,
  battery: null,
};
const speakers: SoundDevice = {
  id: "alsa",
  label: "Speakers",
  kind: "speakers",
  builtIn: true,
  bluetooth: null,
  chosen: true,
  level: { volume: 1, muted: false, balance: 0 },
};

/** A computer with what the test gives it. */
function computer(has: {
  wifi?: SystemNetworkState["wifi"];
  bluetooth?: BluetoothState;
  outputs?: readonly SoundDevice[];
}) {
  const said: string[] = [];
  const network = followed<SystemNetworkState>({
    reach: "none",
    devices: [
      {
        name: "wlan0",
        kind: "wifi",
        state: "connected",
        connection: "",
        addresses: [],
        gateway: "",
        dns: [],
        hardware: "",
      },
    ],
    wifi: has.wifi ?? null,
  });
  const radio = followed<BluetoothState | null>(has.bluetooth ?? null);
  const outputs = followed({ outputs: has.outputs ?? [speakers] });
  /** What the next join and connect do. */
  const does = {
    join: (
      _password: string | undefined,
      _calledOff: AbortSignal | undefined,
      _byItself: boolean | undefined,
    ): Promise<void> => Promise.resolve(),
    connect: (_help: PairingHelp): Promise<void> => Promise.resolve(),
    disconnect: (): Promise<void> => Promise.resolve(),
  };
  const done = (what: string) => {
    said.push(what);
    return Promise.resolve();
  };
  undo.push(
    bindSystemNetworkHost({
      ...network,
      scan: () => said.push("scan"),
      setWifi: (on) => done(`wifi ${String(on)}`),
      join: (_name, how) => does.join(how?.password, how?.calledOff, how?.byItself),
      setConnected: (device, on) => done(`${device} ${String(on)}`),
      forget: (name) => done(`forget ${name}`),
    }),
    bindBluetoothHost({
      ...radio,
      look() {
        said.push("look");
        return () => said.push("stop looking");
      },
      setOn: () => Promise.reject(new Error("It stays off.")),
      connect: (_device, help) => does.connect(help),
      disconnect: () => does.disconnect(),
      forget: (device) => done(`forget ${device}`),
    }),
    bindSystemSoundHost({
      read: () => null,
      set() {},
      setMuted() {},
      subscribe: () => () => {},
      devices: () => ({ inputs: [], programs: [], listening: [], ...outputs.read() }),
      subscribeDevices: outputs.subscribe,
      chooseOutput: (id) => done(`play ${id}`),
      chooseInput: () => Promise.resolve(),
      setLevel() {},
      playTest: () => Promise.resolve(),
    }),
    bindInputDevicesHost({
      layouts: () => Promise.resolve([]),
      read: () => [
        { id: "ps2", name: "Keyboard", kind: "keyboard", builtIn: true, bluetooth: false },
      ],
      subscribe: () => () => {},
    }),
  );
  const ended = new AbortController();
  undo.push(() => {
    ended.abort();
  });
  const nearby = openNearby(ended.signal);
  const kind = (id: NearbyKindId) => nearby.kinds.get().find((each) => each.id === id);
  const thing = (id: NearbyKindId, name: string) =>
    kind(id)?.things.find((each) => each.label === name);
  /** Answers what a thing asks now. */
  const answer = (id: NearbyKindId, name: string, text: string) => {
    const { id: which = "", question } = thing(id, name) ?? {};
    if (!question) throw new Error(`${name} asks nothing`);
    nearby.answer(id, which, question, text);
  };
  return { nearby, network, radio, outputs, does, said, kind, thing, answer, ended };
}

const home = { name: "Home", strength: 70, secure: true, active: false, known: false };
const wifi = (...networks: (typeof home)[]) => ({ on: true, networks, remembered: [] as string[] });

test("a kind is there only where the computer can do something with it", () => {
  const kinds = (has: Parameters<typeof computer>[0]) => {
    const { nearby } = computer(has);
    const ids = nearby.kinds.get().map((each) => each.id);
    for (const each of undo.splice(0).reverse()) each();
    return ids;
  };
  expect(kinds({})).toEqual([]);
  expect(kinds({ wifi: wifi() })).toEqual(["wifi"]);
  expect(kinds({ bluetooth: { on: false, devices: [] } })).toEqual(["sound", "input"]);
  expect(kinds({ outputs: [speakers, { ...speakers, id: "hdmi", chosen: false }] })).toEqual([
    "sound",
  ]);
  // In a browser nothing is bound at all.
  expect(openNearby(new AbortController().signal).kinds.get()).toEqual([]);
});

test("each network says where it stands, those in use first and those gone last", () => {
  const { nearby } = computer({
    wifi: {
      on: true,
      networks: [
        { ...home, name: "Café", secure: false, strength: 30 },
        { ...home, name: "Neighbour", strength: 90 },
        { ...home, name: "Work", known: true },
        { ...home, active: true, known: true, strength: 10 },
      ],
      remembered: ["Home", "Work", "Cabin"],
    },
  });
  expect(nearby.kinds.get()[0]?.things.map((each) => [each.label, each.state, each.can])).toEqual([
    ["Home", "connected", ["disconnect", "forget"]],
    ["Work", "used-before", ["connect", "forget"]],
    ["Neighbour", "needs-password", ["connect"]],
    ["Café", "new", ["connect"]],
    ["Cabin", "out-of-reach", ["forget"]],
  ]);
});

test("a stranger's name stays on its line, in its order", () => {
  expect(plainName("Free\nWi-Fi")).toBe("Free Wi-Fi");
  expect(plainName("\u202eterces\u0007 ")).toBe("terces");
  expect(plainName("\n")).toBe("(no name)");
  expect(plainName("\u200b\u3164\ufeff")).toBe("(no name)");
  expect(plainName("Ho\u00adme\u061c 👩‍💻")).toBe("Home 👩‍💻");
  expect(plainName("😀".repeat(80))).toBe(`${"😀".repeat(63)}…`);
  expect(plainName("x".repeat(200))).toHaveLength(64);
});

test("a password is asked for first, and again when it was wrong", async () => {
  const { nearby, does, thing, network, answer } = computer({ wifi: wifi(home) });
  const given: (string | undefined)[] = [];
  does.join = (password) => {
    given.push(password);
    return password === "right"
      ? Promise.resolve()
      : Promise.reject(new WifiPasswordError("The password is not right."));
  };
  nearby.connect("wifi", "Home");
  expect(given).toEqual([]);
  expect(thing("wifi", "Home")).toMatchObject({
    state: "needs-password",
    question: { kind: "password" },
    can: ["cancel"],
  });
  answer("wifi", "Home", "wrong");
  expect(thing("wifi", "Home")).toMatchObject({ state: "joining", question: null });
  await Bun.sleep(0);
  expect(thing("wifi", "Home")).toMatchObject({
    state: "refused",
    question: { kind: "password" },
    why: "The password is not right.",
  });
  answer("wifi", "Home", "right");
  network.set({ ...network.read(), wifi: wifi({ ...home, active: true, known: true }) });
  await Bun.sleep(0);
  expect(given).toEqual(["wrong", "right"]);
  expect(thing("wifi", "Home")).toMatchObject({ state: "connected", question: null, why: null });
});

test("an open network is joined by itself later only when that is asked for", async () => {
  const cafe = { ...home, name: "Cafe", secure: false };
  const { nearby, does } = computer({ wifi: wifi(cafe, { ...cafe, name: "Old", known: true }) });
  const joined: (boolean | undefined)[] = [];
  does.join = (_password, _calledOff, byItself) => {
    joined.push(byItself);
    return Promise.resolve();
  };
  nearby.connect("wifi", "Cafe");
  await Bun.sleep(0);
  nearby.connect("wifi", "Cafe", { byItself: true });
  await Bun.sleep(0);
  // One that is kept stays as it was.
  nearby.connect("wifi", "Old");
  await Bun.sleep(0);
  expect(joined).toEqual([false, true, undefined]);
});

test("joining can be called off, and what comes of it later is not heard", async () => {
  const { nearby, does, thing } = computer({ wifi: wifi({ ...home, known: true }) });
  let fail = (_error: Error) => {};
  let signal: AbortSignal | undefined;
  does.join = (_password, calledOff) => {
    signal = calledOff;
    return new Promise((_, reject) => {
      fail = reject;
    });
  };
  nearby.connect("wifi", "Home");
  nearby.cancel("wifi", "Home");
  expect(signal?.aborted).toBe(true);
  fail(new Error("called off"));
  await Bun.sleep(0);
  expect(thing("wifi", "Home")).toMatchObject({ state: "used-before", why: null });
});

test("pairing shows its questions, and new headphones play once their sound is there", async () => {
  const { nearby, does, thing, radio, outputs, said, answer } = computer({
    bluetooth: { on: true, devices: [buds] },
  });
  const answers: (string | null)[] = [];
  does.connect = async (help) => {
    const over = new AbortController();
    void help
      .ask({ kind: "type-there", code: "008206", typed: 1 }, over.signal)
      .then((given) => answers.push(given));
    await Bun.sleep(5);
    over.abort();
    answers.push(await help.ask({ kind: "same-code", code: "42" }, new AbortController().signal));
  };
  nearby.connect("sound", BUDS);
  await Bun.sleep(0);
  expect(thing("sound", "Field Buds")).toMatchObject({
    state: "pairing",
    question: { kind: "type-there", code: "008206", typed: 1 },
  });
  await Bun.sleep(10);
  expect(thing("sound", "Field Buds")?.question).toEqual({ kind: "same-code", code: "42" });
  answer("sound", "Field Buds", "");
  await Bun.sleep(5);
  expect(answers).toEqual([null, ""]);
  radio.set({ on: true, devices: [{ ...buds, paired: true, connected: true }] });
  const own = { ...speakers, id: "bluez", bluetooth: BUDS.toLowerCase(), chosen: false };
  outputs.set({ outputs: [speakers, own] });
  await Bun.sleep(0);
  expect(said).toEqual(["play bluez"]);
  outputs.set({
    outputs: [
      { ...speakers, chosen: false },
      { ...own, chosen: true },
    ],
  });
  expect(thing("sound", "Field Buds")).toMatchObject({ state: "connected", inUse: true });
  expect(thing("sound", "Speakers")).toMatchObject({ inUse: false, can: ["connect"] });
  // The headphones are one thing, not also a wired one.
  expect(nearby.kinds.get().find((each) => each.id === "sound")?.things).toHaveLength(2);
  nearby.connect("sound", "alsa");
  expect(said).toEqual(["play bluez", "play alsa"]);
});

test("one that did not answer is out of reach until it is heard again", async () => {
  const known = { ...buds, paired: true, signal: null };
  const { nearby, does, thing, radio } = computer({ bluetooth: { on: true, devices: [known] } });
  does.connect = () => Promise.reject(new BluetoothReachError("It does not answer."));
  expect(thing("sound", "Field Buds")?.state).toBe("used-before");
  nearby.connect("sound", BUDS);
  await Bun.sleep(0);
  expect(thing("sound", "Field Buds")).toMatchObject({
    state: "out-of-reach",
    why: "It does not answer.",
    can: ["connect", "forget"],
  });
  radio.set({ on: true, devices: [{ ...known, signal: 40 }] });
  expect(thing("sound", "Field Buds")).toMatchObject({ state: "used-before", why: null });
});

test("one that will not let go stays connected, and says why", async () => {
  const { nearby, does, thing } = computer({
    bluetooth: { on: true, devices: [{ ...buds, paired: true, connected: true }] },
  });
  does.disconnect = () => Promise.reject(new Error("It is busy."));
  nearby.disconnect("sound", BUDS);
  await Bun.sleep(0);
  expect(thing("sound", "Field Buds")).toMatchObject({ state: "connected", why: "It is busy." });
  nearby.cancel("sound", BUDS);
  expect(thing("sound", "Field Buds")?.why).toBeNull();
});

test("with the radio off, what is known stays, and what was only found goes", async () => {
  const mouse = { ...buds, id: "m", name: "Mouse", kind: "mouse", paired: true } as const;
  const { nearby, radio, kind } = computer({
    bluetooth: { on: true, devices: [mouse, { ...mouse, id: "n", name: "New", paired: false }] },
  });
  expect(kind("input")?.things.map((each) => each.label)).toEqual(["Keyboard", "Mouse", "New"]);
  radio.set({ on: false, devices: radio.read()?.devices ?? [] });
  expect(kind("input")?.things.map((each) => [each.label, each.can])).toEqual([
    ["Keyboard", []],
    ["Mouse", ["forget"]],
  ]);
  nearby.setRadio("input", true);
  await Bun.sleep(0);
  expect([kind("input")?.radio, kind("input")?.why, kind("sound")?.why]).toEqual([
    { on: false },
    "It stays off.",
    "It stays off.",
  ]);
});

test("a thing that did not change stays the same object", () => {
  const { nearby, network, thing } = computer({ wifi: wifi(home, { ...home, name: "Work" }) });
  const before = thing("wifi", "Home");
  network.set({ ...network.read(), wifi: wifi(home, { ...home, name: "Work", strength: 20 }) });
  expect(before).toBeDefined();
  expect(thing("wifi", "Home") === before).toBe(true);
  expect(nearby.kinds.get()[0]?.things[1]?.signal).toBe(20);
});

test("it looks while something looks, and an open question ends with it", async () => {
  const { nearby, does, said, ended } = computer({
    wifi: wifi(home),
    bluetooth: { on: true, devices: [buds] },
  });
  nearby.look("wifi")();
  nearby.look("input")();
  nearby.look("sound");
  let signal: AbortSignal | undefined;
  does.connect = async (help) => {
    signal = help.signal;
    await help.ask({ kind: "code", digits: true }, new AbortController().signal);
  };
  nearby.connect("sound", BUDS);
  await Bun.sleep(0);
  ended.abort();
  expect(signal?.aborted).toBe(true);
  expect(said).toEqual(["scan", "look", "stop looking", "look", "stop looking"]);
});

test("a scan that misses a network leaves what is asked about it", async () => {
  const { nearby, does, thing, network } = computer({ wifi: wifi(home) });
  nearby.connect("wifi", "Home");
  const asked = thing("wifi", "Home")?.question;
  const { reach, devices } = network.read();
  network.set({ reach, devices, wifi: wifi() });
  expect(thing("wifi", "Home")).toMatchObject({ state: "needs-password", signal: null });
  expect(thing("wifi", "Home")?.question === asked).toBe(true);
  does.join = () => Promise.reject(new Error("It could not be connected to."));
  if (asked) nearby.answer("wifi", "Home", asked, "right");
  await Bun.sleep(0);
  expect(thing("wifi", "Home")).toMatchObject({ why: "It could not be connected to." });
  nearby.cancel("wifi", "Home");
  expect(thing("wifi", "Home")).toBeUndefined();
});

test("a yes to one question is none to the next", async () => {
  const { nearby, does, thing } = computer({ bluetooth: { on: true, devices: [buds] } });
  const answers: (string | null)[] = [];
  const never = new AbortController().signal;
  does.connect = async (help) => {
    for (const code of ["111111", "222222", "222222"])
      void help.ask({ kind: "same-code", code }, never).then((given) => answers.push(given));
    await new Promise(() => {});
  };
  nearby.connect("sound", BUDS);
  const now = () => thing("sound", "Field Buds")?.question ?? { kind: "password" };
  expect(now()).toEqual({ kind: "same-code", code: "222222" });
  nearby.answer("sound", BUDS, { kind: "same-code", code: "111111" }, "");
  await Bun.sleep(0);
  expect(answers).toEqual([]);
  nearby.answer("sound", BUDS, now(), "");
  await Bun.sleep(0);
  expect(answers).toEqual([""]);
});

test("one network is joined at a time: the next calls the last off", () => {
  const known = { ...home, known: true };
  const { nearby, does, thing } = computer({ wifi: wifi(known, { ...known, name: "Work" }) });
  const signals: (AbortSignal | undefined)[] = [];
  does.join = (_password, calledOff) => {
    signals.push(calledOff);
    return new Promise(() => {});
  };
  nearby.connect("wifi", "Home");
  nearby.connect("wifi", "Work");
  expect(signals.map((each) => each?.aborted)).toEqual([true, false]);
  expect([thing("wifi", "Home")?.state, thing("wifi", "Work")?.state]).toEqual([
    "used-before",
    "joining",
  ]);
});

test("with nobody left to answer, a question is answered with no", async () => {
  const { nearby, does, ended } = computer({ bluetooth: { on: true, devices: [buds] } });
  let given: string | null | undefined;
  does.connect = async (help) => {
    await Bun.sleep(5);
    given = await help.ask({ kind: "same-code", code: "42" }, new AbortController().signal);
  };
  nearby.connect("sound", BUDS);
  ended.abort();
  await Bun.sleep(10);
  expect(given).toBe(null);
});

test("a printer that is found is added, and one is the default", async () => {
  const said: string[] = [];
  const printer = (id: string, more: Partial<Printer>): Printer => ({
    id,
    label: id,
    model: "Laser 9",
    place: "Second floor",
    state: "ready",
    trouble: null,
    isDefault: false,
    isOwn: true,
    papers: [],
    loaded: null,
    printsColor: true,
    printsBothSides: true,
    ...more,
  });
  const den = { id: "Den", label: "Den", model: "Den", place: "", works: true };
  const state = followed<PrintingState>({
    printers: [
      printer("Study", { isDefault: true, trouble: "It is out of paper." }),
      printer("Office", { isOwn: false, state: "away" }),
    ],
    found: [den, { ...den, id: "Old", label: "Old", works: false }],
    jobs: [],
    why: null,
    isOff: false,
  });
  const done = (what: string) => {
    said.push(what);
    return Promise.resolve();
  };
  undo.push(
    bindPrintingHost({
      ...state,
      look() {
        said.push("look");
        return () => said.push("stop looking");
      },
      switchOn: () => done("switch on"),
      add: (id) => done(`add ${id}`),
      remove: (id) => done(`remove ${id}`),
      setDefault: (id) => done(`default ${id}`),
      lastChoice: () => ({}),
      regionPaper: "",
      print: () => done("print"),
      cancel: () => done("cancel"),
    }),
  );
  const ended = new AbortController();
  undo.push(() => {
    ended.abort();
  });
  const nearby = openNearby(ended.signal);
  const things = () => nearby.kinds.get().find((each) => each.id === "printer")?.things ?? [];
  expect(things().map(({ id, state: is, can, about }) => [id, is, can.join(" "), about])).toEqual([
    ["Study", "connected", "forget", "Laser 9, Second floor"],
    ["Den", "new", "connect", ""],
    ["Old", "new", "", "Den"],
    ["Office", "out-of-reach", "connect", "Laser 9, Second floor"],
  ]);
  expect(things()[0]).toMatchObject({ inUse: true, trouble: "It is out of paper.", why: null });
  const stop = nearby.look("printer");
  nearby.connect("printer", "Den");
  expect(things()[1]?.state).toBe("joining");
  await Bun.sleep(0);
  nearby.connect("printer", "Office");
  nearby.forget("printer", "Study");
  await Bun.sleep(0);
  stop();
  expect(said).toEqual(["look", "add Den", "default Office", "remove Study", "stop looking"]);
});

test("computers with Yore and servers of this network are one kind, each with what it offers", () => {
  const key = "a".repeat(64);
  const yore = followed<ComputersState | null>({
    network: "online",
    error: "",
    computers: [
      {
        id: key,
        name: "Ada",
        known: true,
        poses: null,
        folder: "/run/neighbors/Ada",
        web: true,
        screen: false,
        shell: true,
        why: null,
      },
      {
        id: "b".repeat(64),
        name: "Ada",
        known: false,
        poses: "Ada",
        folder: null,
        web: false,
        screen: false,
        shell: true,
        why: null,
      },
    ],
  });
  let hears: (found: readonly FoundServer[]) => void = () => {};
  const nothing = () => Promise.reject(new Error("not asked here"));
  undo.push(
    bindComputersHost({ ...yore, look: () => () => {}, connect: () => Promise.resolve() }),
    bindFileServersHost({
      read: () => [],
      subscribe: () => () => {},
      look(listener) {
        hears = listener;
        return () => {
          hears = () => {};
        };
      },
      folders: nothing,
      connect: nothing,
      disconnect: nothing,
      forget: nothing,
      lookForDevices: nothing,
    }),
  );
  const ended = new AbortController();
  undo.push(() => {
    ended.abort();
  });
  const nearby = openNearby(ended.signal);
  const things = () => nearby.kinds.get().find(({ id }) => id === "computer")?.things ?? [];
  const stop = nearby.look("computer");
  hears([
    { name: "NAS", kind: "sftp", address: "sftp://nas.local" },
    { name: "NAS", kind: "smb", address: "smb://nas.local" },
    { name: "NAS", kind: "smb", address: "smb://stranger.local" },
  ]);
  const seen = things();
  expect(seen.map(({ label, offers }) => [label, offers])).toEqual([
    ["Ada", { files: "/run/neighbors/Ada", web: `yore://${key}/`, shell: key }],
    ["Ada", { shell: "b".repeat(64) }],
    // A server that can be spoken to in two ways is one, opened in the better;
    // another that takes its name hides it from nobody.
    ["NAS", { files: "smb://nas.local" }],
    ["NAS", { files: "smb://stranger.local" }],
  ]);
  expect(seen.map(({ trouble, about }) => trouble ?? about)).toEqual([
    "Known",
    "Not the “Ada” you know",
    "Windows sharing at nas.local",
    "Windows sharing at stranger.local",
  ]);
  stop();
  yore.set({ network: "offline", error: "No relay answers", computers: [] });
  expect(nearby.kinds.get().find(({ id }) => id === "computer")).toMatchObject({
    isOff: true,
    why: "No relay answers",
  });
});
