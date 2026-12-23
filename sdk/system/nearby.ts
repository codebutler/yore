// What this computer can be connected to without a cable, and what it uses in
// the same place: Wi-Fi networks, headphones and speakers, keyboards and mice,
// printers, other computers.
// One model of kinds and of the things found of each, whatever finds them.
// A kind is there only where the computer can do something with it, so in a
// browser there are none.
//
// TypeScript only: a script does not see what is around the computer.

import {
  bluetoothHost,
  BluetoothReachError,
  type BluetoothDevice,
  type BluetoothKind,
  type PairingQuestion,
} from "../platform/bluetooth.ts";
import { computersHost, type FoundComputer } from "../platform/computers.ts";
import {
  fileServersHost,
  parseServerAddress,
  SERVER_KINDS,
  type FoundServer,
} from "../platform/file-servers.ts";
import { plainName } from "../std/plain-name.ts";
import { inputDevicesHost, type InputDevice } from "../platform/input-devices.ts";
import { printingHost, type FoundPrinter, type Printer } from "../platform/printing.ts";
import {
  systemNetworkHost,
  WifiPasswordError,
  type SystemNetworkState,
  type WifiJoin,
} from "../platform/system-network.ts";
import { systemSoundHost, type SoundDevice } from "../platform/system-sound.ts";
import { signal, type ReadSignal } from "../std/signal.ts";

export type NearbyKindId = "wifi" | "sound" | "input" | "printer" | "computer";

export type NearbyState =
  /** Found, and never used here. */
  | "new"
  /** Never used here, and it wants a password. */
  | "needs-password"
  /** Connected before: it needs no question. */
  | "used-before"
  /** Known, and not found now. */
  | "out-of-reach"
  | "joining"
  /** Being paired, with a question for the user. */
  | "pairing"
  | "connected"
  /** The last try failed: `why` says how. */
  | "refused";

export type NearbyQuestion = { readonly kind: "password" } | PairingQuestion;

/** What another computer offers. */
export type NearbyOffer = "files" | "web" | "screen" | "shell";

export interface NearbyThing {
  /** The same for as long as it is the same thing. */
  readonly id: string;
  readonly label: string;
  readonly what:
    | "network"
    | "printer"
    | "computer"
    | "server"
    | BluetoothKind
    | SoundDevice["kind"]
    | InputDevice["kind"];
  /** The computer has been connected to it before; of another computer: the
   *  user always lets it in. */
  readonly known: boolean;
  /** A network with a password, known or not. */
  readonly secure: boolean;
  /** It can also type like a keyboard, although it is none by its kind. */
  readonly alsoTypes: boolean;
  readonly state: NearbyState;
  /** Whether the computer plays its sound through it, or prints on it. */
  readonly inUse: boolean;
  /** Plugged in, or part of the computer: always connected. */
  readonly wired: boolean;
  readonly builtIn: boolean;
  /** 0 to 100; null where it is not measured. */
  readonly signal: number | null;
  /** 0 to 100; null where it does not say. */
  readonly battery: number | null;
  /** What it waits to be told (`answer`). */
  readonly question: NearbyQuestion | null;
  /** Why the last action failed. */
  readonly why: string | null;
  /** What it is and where, as far as it says; "" for most. */
  readonly about: string;
  /** What it wants of somebody ("It is out of paper."), or null. */
  readonly trouble: string | null;
  /** Where each thing a computer offers is: its files a folder of this
   *  computer or a server's address, its site and its screen an address, its
   *  shell the computer's key. */
  readonly offers: Readonly<Partial<Record<NearbyOffer, string>>>;
  /** What can be done with it now. "connect" on a connected one makes it the
   *  one in use. */
  readonly can: readonly ("connect" | "disconnect" | "forget" | "cancel")[];
}

export interface NearbyKind {
  readonly id: NearbyKindId;
  /** The radio it is found with; null where it needs none. Headphones and
   *  keyboards share theirs. */
  readonly radio: { readonly on: boolean } | null;
  /** Why the radio could not be switched, or nothing can be found. */
  readonly why: string | null;
  /** What finds them does not run, and can be switched on. */
  readonly isOff: boolean;
  readonly things: readonly NearbyThing[];
}

export interface Nearby {
  readonly kinds: ReadSignal<readonly NearbyKind[]>;
  /** Looks for things of `kind` until the returned function runs. */
  look(kind: NearbyKindId): () => void;
  /** Connects a thing. It asks what it needs with its `question`. A network
   *  that asks nothing is joined by itself from now on only with `byItself`:
   *  anybody can offer another of its name. */
  connect(kind: NearbyKindId, id: string, options?: { readonly byItself?: boolean }): void;
  /** Answers a thing's `question`; where it is yes or no, any text is yes. An
   *  answer to one that is no longer asked is dropped. A password also says
   *  whether the network is joined by itself from now on. */
  answer(
    kind: NearbyKindId,
    id: string,
    question: NearbyQuestion,
    text: string,
    options?: { readonly byItself?: boolean },
  ): void;
  /** Calls off what a thing is doing, or takes away why it failed. */
  cancel(kind: NearbyKindId, id: string): void;
  disconnect(kind: NearbyKindId, id: string): void;
  forget(kind: NearbyKindId, id: string): void;
  setRadio(kind: NearbyKindId, on: boolean): void;
  /** Switches on what a kind needs, where it is off; the system may ask for a
   *  password. Rejects with why it stays off. */
  switchOn(kind: NearbyKindId): Promise<void>;
}

export { plainName };

const SCAN_EVERY_MS = 12_000;
/** The sound follows a moment after the headphones. */
const SOUND_MS = 8000;

/** What was tried with a thing, until it is done or taken away. */
interface Try {
  /** Null once it is over: what is left is why. */
  running: AbortController | null;
  question: NearbyQuestion | null;
  /** Hands the pairing its answer. */
  reply: ((text: string) => void) | null;
  why: string | null;
  unreachable: boolean;
  /** The thing as it was last found: it stays while a scan misses it. */
  found?: Found;
  /** How the thing was found when the try was over. */
  ended?: { readonly state: NearbyState; readonly heard: boolean };
}

/** What most things are not. */
const PLAIN = {
  known: false,
  secure: false,
  alsoTypes: false,
  inUse: false,
  wired: false,
  builtIn: false,
  about: "",
  trouble: null,
  offers: {},
};

/** What a thing is without what is being tried with it. */
type Found = Omit<NearbyThing, "question" | "why" | keyof typeof PLAIN> &
  Partial<Pick<NearbyThing, keyof typeof PLAIN>>;

const SOUND_KINDS: readonly BluetoothKind[] = ["headphones", "speaker"];
const INPUT_KINDS: readonly BluetoothKind[] = ["keyboard", "mouse", "gamepad", "tablet"];
const sameAddress = (a: string | null, b: string) => a?.toUpperCase() === b.toUpperCase();
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

function networksOf(state: SystemNetworkState): readonly Found[] {
  const { wifi } = state;
  if (!wifi?.on) return [];
  const connecting = state.devices.some(
    (each) => each.kind === "wifi" && each.state === "connecting",
  );
  const reached = new Set(wifi.networks.map((each) => each.name));
  return [
    ...wifi.networks.map(
      (each): Found => ({
        id: each.name,
        label: plainName(each.name),
        what: "network",
        known: each.known,
        secure: each.secure,
        state: each.active
          ? connecting
            ? "joining"
            : "connected"
          : each.known
            ? "used-before"
            : each.secure
              ? "needs-password"
              : "new",
        signal: each.strength,
        battery: null,
        can: [each.active ? "disconnect" : "connect", ...(each.known ? (["forget"] as const) : [])],
      }),
    ),
    ...wifi.remembered
      .filter((name) => !reached.has(name))
      .map(
        (name): Found => ({
          id: name,
          label: plainName(name),
          what: "network",
          known: true,
          state: "out-of-reach",
          signal: null,
          battery: null,
          can: ["forget"],
        }),
      ),
  ];
}

function deviceOf(device: BluetoothDevice, on: boolean, output: SoundDevice | undefined): Found {
  const { connected, paired } = device;
  return {
    id: device.id,
    label: plainName(device.name),
    what: device.kind,
    known: paired,
    alsoTypes: device.alsoTypes,
    state: connected ? "connected" : paired ? "used-before" : "new",
    inUse: output?.chosen ?? false,
    signal: device.signal,
    battery: device.battery,
    can: [
      ...(on && (!connected || (output && !output.chosen)) ? (["connect"] as const) : []),
      ...(connected ? (["disconnect"] as const) : []),
      ...(paired ? (["forget"] as const) : []),
    ],
  };
}

const wired = (each: {
  readonly id: string;
  readonly label: string;
  readonly what: Found["what"];
  readonly builtIn: boolean;
  readonly chosen?: boolean;
}): Found => ({
  id: each.id,
  label: each.label,
  what: each.what,
  state: "connected",
  inUse: each.chosen ?? false,
  wired: true,
  builtIn: each.builtIn,
  signal: null,
  battery: null,
  can: each.chosen === false ? ["connect"] : [],
});

const aboutPrinter = ({ label, model, place }: FoundPrinter | Printer) =>
  [model, place].filter((each) => each && each !== label).join(", ");

const printerOf = (each: Printer): Found => ({
  id: each.id,
  label: plainName(each.label),
  what: "printer",
  known: each.isOwn,
  state: each.state === "away" ? "out-of-reach" : "connected",
  inUse: each.isDefault,
  about: aboutPrinter(each),
  trouble: each.trouble,
  signal: null,
  battery: null,
  can: [
    ...(each.isDefault ? [] : (["connect"] as const)),
    ...(each.isOwn ? (["forget"] as const) : []),
  ],
});

const newPrinterOf = (each: FoundPrinter): Found => ({
  id: each.id,
  label: plainName(each.label),
  what: "printer",
  state: "new",
  about: aboutPrinter(each),
  trouble: each.works ? null : "It prints only with a driver of its maker.",
  signal: null,
  battery: null,
  can: each.works ? ["connect"] : [],
});

const computerOf = (each: FoundComputer): Found => ({
  id: each.id,
  label: plainName(each.name),
  what: "computer",
  state: "new",
  known: each.known,
  about: each.known ? "Known" : "Yore",
  trouble: each.why ?? (each.poses === null ? null : `Not the “${plainName(each.poses)}” you know`),
  offers: {
    ...(each.folder === null ? {} : { files: each.folder }),
    ...(each.web ? { web: `yore://${each.id}/` } : {}),
    ...(each.screen ? { screen: `porthole:join?key=${each.id}` } : {}),
    ...(each.shell ? { shell: each.id } : {}),
  },
  signal: null,
  battery: null,
  can: [],
});

const hostOf = ({ address }: FoundServer) => parseServerAddress(address)?.host ?? address;

/** One for each server, which says every way it can be spoken to. The first of
 *  `SERVER_KINDS` it has is the one it is opened with. Anybody can announce any
 *  name, so two hosts are two. */
function serversOf(found: readonly FoundServer[]): readonly Found[] {
  const order = Object.keys(SERVER_KINDS);
  const byHost = new Map<string, FoundServer>();
  const names = new Map<string, Set<string>>();
  for (const each of found) {
    const host = hostOf(each);
    names.set(each.name, (names.get(each.name) ?? new Set()).add(host));
    const other = byHost.get(`${each.name}\n${host}`);
    if (!other || order.indexOf(each.kind) < order.indexOf(other.kind))
      byHost.set(`${each.name}\n${host}`, each);
  }
  return [...byHost.values()].map((each) => ({
    id: each.address,
    label: plainName(each.name),
    what: "server",
    state: "new",
    about:
      SERVER_KINDS[each.kind].word +
      ((names.get(each.name)?.size ?? 0) > 1 ? ` at ${plainName(hostOf(each))}` : ""),
    offers: { files: each.address },
    signal: null,
    battery: null,
    can: [],
  }));
}

/** Those in use first, then those known, then the strongest. What is tried
 *  with a thing does not move it: it is under the pointer. */
const RANK: Readonly<Record<NearbyState, number>> = {
  connected: 0,
  joining: 0,
  "used-before": 1,
  new: 2,
  "needs-password": 2,
  pairing: 2,
  refused: 2,
  "out-of-reach": 3,
};
const inOrder = (a: Found, b: Found) =>
  RANK[a.state] - RANK[b.state] ||
  Math.ceil((b.signal ?? 0) / 25) - Math.ceil((a.signal ?? 0) / 25) ||
  a.label.localeCompare(b.label) ||
  (a.id < b.id ? -1 : 1);

/** Follows what is nearby until `ended` aborts. `only` leaves out the rest:
 *  the networks, and what is plugged in. */
export function openNearby(
  ended: AbortSignal,
  options: { readonly only?: "bluetooth" } = {},
): Nearby {
  const all = options.only === undefined;
  const network = all ? systemNetworkHost() : null;
  const bluetooth = bluetoothHost();
  const sound = systemSoundHost();
  const input = all ? inputDevicesHost() : null;
  const printing = all ? printingHost() : null;
  const computers = all ? computersHost() : null;
  const fileServers = all ? fileServersHost() : null;
  let servers: readonly FoundServer[] = [];
  const tries = new Map<string, Try>();
  const radioWhy = new Map<"wifi" | "bluetooth", string>();
  const keyOf = (kind: NearbyKindId, id: string) => `${kind} ${id}`;
  const radioOf = (kind: NearbyKindId) => (kind === "wifi" ? "wifi" : "bluetooth");

  /** `found`, with what is tried with it. */
  const withTry = (kind: NearbyKindId, found: Found): NearbyThing => {
    const key = keyOf(kind, found.id);
    const base = { ...PLAIN, ...found };
    let tried = tries.get(key);
    if (tried) tried.found = found;
    if (tried && !tried.running) {
      tried.ended ??= { state: found.state, heard: found.signal !== null };
      // It is forgotten once the thing got there by itself, or is heard again.
      if (
        (found.state === "connected" && tried.ended.state !== "connected") ||
        (tried.unreachable && !tried.ended.heard && found.signal !== null)
      ) {
        tries.delete(key);
        tried = undefined;
      }
    }
    if (!tried) return { ...base, question: null, why: null };
    const { question, why } = tried;
    if (question?.kind === "password")
      return {
        ...base,
        state: why === null ? "needs-password" : "refused",
        question,
        why,
        can: ["cancel"],
      };
    if (tried.running)
      return { ...base, state: question ? "pairing" : "joining", question, why, can: ["cancel"] };
    return {
      ...base,
      state:
        found.state === "connected" ? "connected" : tried.unreachable ? "out-of-reach" : "refused",
      question,
      why,
    };
  };

  let before = new Map<string, readonly [string, NearbyThing]>();
  const read = (): readonly NearbyKind[] => {
    const now = new Map<string, readonly [string, NearbyThing]>();
    /** What is tried with something that is not found just now. */
    const missed = (id: NearbyKindId, found: readonly Found[]) =>
      [...tries]
        .filter(([key]) => key.startsWith(keyOf(id, "")))
        .flatMap(([, tried]) => tried.found ?? [])
        .filter((each) => !found.some((other) => other.id === each.id))
        .map((each) => ({ ...each, signal: null }));
    const kind = (id: NearbyKindId, on: boolean | null, found: readonly Found[]): NearbyKind => ({
      id,
      radio: on === null ? null : { on },
      why: on === null ? null : (radioWhy.get(radioOf(id)) ?? null),
      isOff: false,
      things: [...found, ...(on === false ? [] : missed(id, found))].sort(inOrder).map((each) => {
        // The same object while nothing about it changed: its row stays.
        const thing = withTry(id, each);
        const key = keyOf(id, each.id);
        const says = JSON.stringify(thing);
        const last = before.get(key);
        const same = last?.[0] === says && last[1].question === thing.question;
        const entry = same ? last : ([says, thing] as const);
        now.set(key, entry);
        return entry[1];
      }),
    });
    const kinds: NearbyKind[] = [];
    const net = network?.read();
    if (net?.wifi) kinds.push(kind("wifi", net.wifi.on, networksOf(net)));
    const radio = bluetooth?.read() ?? null;
    const outputs = sound?.devices()?.outputs ?? [];
    const devices = (wanted: readonly BluetoothKind[]) =>
      (radio?.devices ?? [])
        // One found is gone with the radio that found it.
        .filter((each) => wanted.includes(each.kind) && (radio?.on || each.paired))
        .map((each) =>
          deviceOf(
            each,
            radio?.on ?? false,
            outputs.find(({ bluetooth: address }) => sameAddress(address, each.id)),
          ),
        );
    if (radio || outputs.length > 1)
      kinds.push(
        kind("sound", radio ? radio.on : null, [
          ...outputs
            .filter((each) => each.bluetooth === null)
            .map((each) => wired({ ...each, what: each.kind })),
          ...devices(SOUND_KINDS),
        ]),
      );
    if (radio)
      kinds.push(
        kind("input", radio.on, [
          ...(input?.read().filter((one) => !one.bluetooth) ?? []).map((each) =>
            wired({ ...each, label: each.name, what: each.kind }),
          ),
          ...devices(INPUT_KINDS),
        ]),
      );
    const prints = printing?.read();
    if (prints)
      kinds.push({
        ...kind("printer", null, [
          ...prints.printers.map(printerOf),
          ...prints.found.map(newPrinterOf),
        ]),
        why: prints.why,
        isOff: prints.isOff,
      });
    if (computers || fileServers) {
      const yore = computers?.read();
      kinds.push({
        ...kind("computer", null, [
          ...(yore?.computers ?? []).map(computerOf),
          ...serversOf(servers),
        ]),
        why: yore?.network === "offline" && yore.error ? yore.error : null,
        isOff: yore?.network === "offline",
      });
    }
    before = now;
    return kinds;
  };

  const kinds = signal<readonly NearbyKind[]>(read());
  const changed = () => {
    if (!ended.aborted) kinds.set(read());
  };
  const stops = [
    network?.subscribe(changed),
    bluetooth?.subscribe(changed),
    all ? sound?.subscribeDevices(changed) : undefined,
    input?.subscribe(changed),
    printing?.subscribe(changed),
    computers?.subscribe(changed),
  ];
  ended.addEventListener(
    "abort",
    () => {
      for (const stop of stops) stop?.();
      // One nobody can answer any more is called off; the rest goes on.
      for (const tried of tries.values())
        if (tried.question && tried.running) tried.running.abort();
      tries.clear();
    },
    { once: true },
  );

  const isTrying = (key: string) => {
    const tried = tries.get(key);
    return tried !== undefined && tried.running !== null;
  };
  /** Runs `what` as the thing's one try. */
  const attempt = (key: string, what: (tried: Try, calledOff: AbortSignal) => Promise<void>) => {
    const running = new AbortController();
    const found = tries.get(key)?.found;
    const tried: Try = {
      running,
      question: null,
      reply: null,
      why: null,
      unreachable: false,
      ...(found && { found }),
    };
    tries.set(key, tried);
    changed();
    const over = (left: Partial<Try> | null) => {
      // Called off, or another try has taken its place.
      if (tries.get(key) !== tried) return;
      if (left) Object.assign(tried, { running: null, question: null, reply: null }, left);
      else tries.delete(key);
      changed();
    };
    what(tried, running.signal).then(
      () => {
        over(null);
      },
      (error: unknown) => {
        over({
          why: reason(error),
          unreachable: error instanceof BluetoothReachError,
          question: error instanceof WifiPasswordError ? { kind: "password" } : null,
        });
      },
    );
  };

  const outputOf = (address: string) =>
    sound?.devices()?.outputs.find((each) => sameAddress(each.bluetooth, address));
  /** Plays through a device once its sound is there; one that has none is
   *  connected all the same. */
  const playThrough = async (address: string, calledOff: AbortSignal) => {
    if (!sound) return;
    let stop = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    let quit = () => {};
    const output = await new Promise<SoundDevice | undefined>((resolve) => {
      const seen = () => {
        const found = outputOf(address);
        if (found) resolve(found);
      };
      quit = () => {
        resolve(undefined);
      };
      calledOff.addEventListener("abort", quit, { once: true });
      timer = setTimeout(quit, SOUND_MS);
      stop = sound.subscribeDevices(seen);
      seen();
    }).finally(() => {
      stop();
      clearTimeout(timer);
      calledOff.removeEventListener("abort", quit);
    });
    if (output && !output.chosen) await sound.chooseOutput(output.id);
  };

  const joinNetwork = (name: string, how: WifiJoin = {}) => {
    // The radio can join one at a time.
    for (const [key, tried] of tries)
      if (key.startsWith("wifi ") && tried.running) {
        tries.delete(key);
        tried.running.abort();
      }
    attempt(keyOf("wifi", name), async (_tried, calledOff) => {
      await network?.join(name, { ...how, calledOff });
    });
  };
  const connectDevice = (kind: NearbyKindId, id: string) => {
    attempt(keyOf(kind, id), async (tried, calledOff) => {
      const connected = bluetooth?.read()?.devices.find((each) => each.id === id)?.connected;
      if (!connected)
        await bluetooth?.connect(id, {
          signal: calledOff,
          ask: (question, over) =>
            new Promise((resolve) => {
              // Nobody is there to answer.
              if (ended.aborted) {
                resolve(null);
                return;
              }
              tried.question = question;
              tried.reply = resolve;
              over.addEventListener(
                "abort",
                () => {
                  resolve(null);
                  if (tried.question !== question) return;
                  tried.question = null;
                  tried.reply = null;
                  changed();
                },
                { once: true },
              );
              changed();
            }),
        });
      if (kind === "sound") await playThrough(id, calledOff);
    });
  };
  /** Does what needs no answer; why it could not stays with the thing. */
  const act = (kind: NearbyKindId, id: string, what: Promise<void> | undefined) => {
    const key = keyOf(kind, id);
    if (!isTrying(key)) tries.delete(key);
    changed();
    what?.catch((error: unknown) => {
      if (tries.has(key)) return;
      tries.set(key, {
        running: null,
        question: null,
        reply: null,
        why: reason(error),
        unreachable: false,
      });
      changed();
    });
  };

  const look = {
    wifi() {
      network?.scan();
      const timer = setInterval(() => {
        network?.scan();
      }, SCAN_EVERY_MS);
      return () => {
        clearInterval(timer);
      };
    },
    bluetooth: () => bluetooth?.look() ?? (() => {}),
  };

  const lookForComputers = () => {
    const stop = computers?.look();
    const deaf = fileServers?.look((found) => {
      servers = found;
      changed();
    });
    return () => {
      stop?.();
      deaf?.();
    };
  };

  return {
    kinds,
    look(kind) {
      if (ended.aborted) return () => {};
      const stop =
        kind === "computer"
          ? lookForComputers()
          : kind === "printer"
            ? (printing?.look() ?? (() => {}))
            : look[radioOf(kind)]();
      const done = () => {
        ended.removeEventListener("abort", done);
        stop();
      };
      ended.addEventListener("abort", done, { once: true });
      return done;
    },
    connect(kind, id, { byItself = false } = {}) {
      const key = keyOf(kind, id);
      if (isTrying(key) || kind === "computer") return;
      if (kind === "wifi") {
        const found = network?.read()?.wifi?.networks.find((each) => each.name === id);
        if (!found?.secure || found.known) {
          joinNetwork(id, found?.known ? {} : { byItself });
          return;
        }
        tries.set(key, {
          running: null,
          question: { kind: "password" },
          reply: null,
          why: null,
          unreachable: false,
        });
        changed();
        return;
      }
      if (kind === "printer") {
        const isNew = printing?.read()?.found.some((each) => each.id === id);
        attempt(key, async () => {
          await (isNew ? printing?.add(id) : printing?.setDefault(id));
        });
        return;
      }
      const output = sound?.devices()?.outputs.find((each) => each.id === id);
      if (kind === "sound" && output && sound) attempt(key, () => sound.chooseOutput(id));
      else connectDevice(kind, id);
    },
    answer(kind, id, question, text, { byItself } = {}) {
      const tried = tries.get(keyOf(kind, id));
      if (tried?.question !== question) return;
      if (question.kind === "password") {
        joinNetwork(id, { password: text, byItself });
        return;
      }
      const { reply } = tried;
      if (!reply) return;
      tried.question = null;
      tried.reply = null;
      reply(text);
      changed();
    },
    cancel(kind, id) {
      const key = keyOf(kind, id);
      const tried = tries.get(key);
      tries.delete(key);
      tried?.running?.abort();
      changed();
    },
    disconnect(kind, id) {
      // A printer is only made the default, or forgotten; a computer only opened.
      if (kind === "printer" || kind === "computer") return;
      if (kind !== "wifi") {
        act(kind, id, bluetooth?.disconnect(id));
        return;
      }
      const radio = network
        ?.read()
        ?.devices.find((each) => each.kind === "wifi" && each.state !== "disconnected");
      if (radio) act(kind, id, network?.setConnected(radio.name, false));
    },
    forget(kind, id) {
      if (kind === "computer") return;
      const by = { wifi: network, sound: bluetooth, input: bluetooth };
      act(kind, id, kind === "printer" ? printing?.remove(id) : by[kind]?.forget(id));
    },
    async switchOn(kind) {
      if (kind === "printer") await printing?.switchOn();
      else if (kind === "computer") await computers?.connect();
    },
    setRadio(kind, on) {
      const radio = radioOf(kind);
      radioWhy.delete(radio);
      // What was asked for or went wrong is over with the radio.
      if (!on)
        for (const [key, tried] of tries)
          if (!tried.running && key.startsWith("wifi ") === (radio === "wifi")) tries.delete(key);
      changed();
      (radio === "wifi" ? network?.setWifi(on) : bluetooth?.setOn(on))?.catch((error: unknown) => {
        radioWhy.set(radio, reason(error));
        changed();
      });
    },
  };
}
