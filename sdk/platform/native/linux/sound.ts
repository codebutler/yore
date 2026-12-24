// The computer's sound, kept by PipeWire: its volume, what it plays through and
// hears, and the programs that play, all read and changed with `pactl`, whose
// `subscribe` says every change of them. (WirePlumber's `wpctl` knows only one
// volume for all of a device's channels: setting it loses the balance.)
import { execFile, spawn } from "node:child_process";
import { isRecord } from "../../../std/record.ts";
import type {
  SoundDevice,
  SoundDevices,
  SoundLevel,
  SoundListener,
  SoundPart,
  SoundProgram,
  SystemSoundHost,
  SystemVolume,
} from "../../system-sound.ts";
import { testSound, TEST_RATE } from "./test-sound.ts";

type Row = Record<string, unknown>;
const records = (value: unknown): readonly Row[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];
const word = (value: unknown) => (typeof value === "string" ? value : "");
const parsed = (json: string): unknown => {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
};
const properties = (of: Row): Row => (isRecord(of["properties"]) ? of["properties"] : {});

/** What stands in for an output where there is none. */
const NOTHING = "auto_null";
/** `pactl`'s full volume. */
const FULL = 65536;

const channels = (of: Row): readonly string[] =>
  isRecord(of["volume"]) ? Object.keys(of["volume"]) : [];
const isLeft = (channel: string) => channel.includes("left");
const isRight = (channel: string) => channel.includes("right");

/** How loud a sink, a source or a stream is. */
export function readLevel(of: Row): SoundLevel {
  const names = channels(of);
  const volumes = isRecord(of["volume"]) ? Object.values(of["volume"]) : [];
  const loudest = Math.max(
    0,
    ...volumes.map((each) => (isRecord(each) ? Number(each["value"]) || 0 : 0)),
  );
  const balance = Number(of["balance"]) || 0;
  return {
    // Above 1 is louder than the hardware's own scale; Yore's stops there.
    volume: Math.min(1, Math.round((loudest / FULL) * 1000) / 1000),
    muted: of["mute"] === true,
    balance: names.some(isLeft) && names.some(isRight) ? Math.min(1, Math.max(-1, balance)) : null,
  };
}

/** What each channel is set to for `level`. */
export function channelVolumes(names: readonly string[], level: SoundLevel): readonly string[] {
  const { volume, balance } = level;
  const shift = balance ?? 0;
  return names.map((name) => {
    const side = isLeft(name) ? Math.min(1, 1 - shift) : isRight(name) ? Math.min(1, 1 + shift) : 1;
    return String(Math.round(volume * side * FULL));
  });
}

/** The sinks or the sources `pactl` lists. One with nothing plugged into it (a
 *  screen's, the headphones' socket) is none, and neither is what only hears
 *  an output. */
export function parseDevices(
  json: string,
  chosen: string,
  own: { readonly speakers: string; readonly headphones: string },
): readonly SoundDevice[] {
  return records(parsed(json)).flatMap((sink) => {
    const id = word(sink["name"]);
    const about = properties(sink);
    if (!id || id === NOTHING || about["device.class"] === "monitor") return [];
    const ports = records(sink["ports"]);
    const away =
      ports.length > 0 && ports.every((each) => each["availability"] === "not available");
    if (away && id !== chosen) return [];
    const port = word(ports.find((each) => each["name"] === sink["active_port"])?.["type"]);
    const form = word(about["device.form_factor"]);
    const bluetooth = word(about["api.bluez5.address"]) || null;
    const says = `${port} ${form}`.toLowerCase();
    const kind = /head(phone|set|s-free)|hands-free/.test(says)
      ? "headphones"
      : /hdmi|displayport|\btv\b/.test(says)
        ? "screen"
        : /speaker|internal|hifi/.test(says)
          ? "speakers"
          : "other";
    const builtIn = !bluetooth && form === "internal" && kind !== "screen";
    const label =
      builtIn && kind === "speakers"
        ? own.speakers
        : builtIn && kind === "headphones"
          ? own.headphones
          : word(sink["description"]) || id;
    return [{ id, label, kind, builtIn, bluetooth, chosen: id === chosen, level: readLevel(sink) }];
  });
}

const streamName = (about: Row): string =>
  word(about["application.name"]) ||
  word(about["application.process.binary"]) ||
  word(about["media.name"]);

/** The programs that hear one of `sources` now, from the streams that record,
 *  and which. One that waits hears nothing, and one that hears an output (a
 *  recording of what plays) does not hear the user. */
export function parseListening(json: string, sources: string): readonly SoundListener[] {
  const known = new Map(records(parsed(sources)).map((each) => [each["index"], each]));
  const heard = new Map<string, SoundListener>();
  for (const stream of records(parsed(json))) {
    const source = known.get(stream["source"]);
    if (stream["corked"] === true) continue;
    if (source && properties(source)["device.class"] === "monitor") continue;
    const program = streamName(properties(stream)) || "A program";
    const input = word(source?.["name"]);
    heard.set(`${program}\n${input}`, { program, input });
  }
  return [...heard.values()];
}

/** The programs that play something, from `pactl`'s streams. */
export function parsePrograms(json: string): readonly SoundProgram[] {
  return records(parsed(json)).flatMap((stream) => {
    const about = properties(stream);
    const media = word(about["media.name"]);
    const label = streamName(about);
    if (!label || typeof stream["index"] !== "number") return [];
    return [
      {
        id: String(stream["index"]),
        label,
        plays: media === label ? "" : media,
        level: readLevel(stream),
      },
    ];
  });
}

const OUTPUTS = { speakers: "Built-in speakers", headphones: "Headphones" };
const INPUTS = { speakers: "Built-in microphone", headphones: "Headset microphone" };

type Run = (args: readonly string[], input?: Uint8Array) => Promise<string | null>;

/** `pactl` says what happened in the user's language otherwise. */
const plain = () => ({ ...process.env, LC_ALL: "C.UTF-8" });

/** What the command answers; null when it did not in time. */
const runCommand: Run = (args, input) =>
  new Promise((resolve) => {
    const child = execFile(
      input ? "pacat" : "pactl",
      args,
      { timeout: 5000, env: plain(), maxBuffer: 1 << 24 },
      (error, answer) => {
        resolve(error?.killed ? null : answer);
      },
    );
    if (!input) return;
    // It may end before it has read all of it.
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });

/** How long after it ended `pactl subscribe` is started again: longer each time
 *  it ends at once, which it does where there is no server. */
const AGAIN_MS = 5000;
const AGAIN_MOST_MS = 30_000;

/** The wait after one of `last` (0: the first), when it ran for `ranMs`. */
export function followAgainAfter(last: number, ranMs: number): number {
  // It ran, so there was a server, which is most likely starting anew.
  if (last === 0 || ranMs >= AGAIN_MS) return AGAIN_MS;
  return Math.min(last * 2, AGAIN_MOST_MS);
}

/** Hears each line of `pactl subscribe`; returns its stop. */
function followChanges(heard: (line: string) => void): () => void {
  let stopped = false;
  let child: ReturnType<typeof spawn> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pause = 0;
  const start = () => {
    const since = performance.now();
    const started = spawn("pactl", ["subscribe"], {
      env: plain(),
      stdio: ["ignore", "pipe", "ignore"],
    });
    child = started;
    let missing = false;
    started.on("error", (error) => {
      missing = true;
      console.warn(`[sound] changes made elsewhere are not followed: ${error.message}`);
    });
    let unread = "";
    started.stdout.on("data", (bytes: Buffer) => {
      const lines = (unread + bytes.toString()).split("\n");
      unread = lines.pop() ?? "";
      if (!stopped) for (const line of lines) heard(line);
    });
    // The sound's server was not there yet, or started anew.
    started.on("exit", () => {
      if (stopped || missing) return;
      pause = followAgainAfter(pause, performance.now() - since);
      timer = setTimeout(() => {
        start();
        heard("Event 'change' on server");
      }, pause);
      timer.unref();
    });
  };
  start();
  // It outlives a process that ends without stopping it, and a session does not
  // end before the last of its programs has.
  const end = () => {
    child?.kill();
  };
  process.on("exit", end);
  return () => {
    stopped = true;
    process.off("exit", end);
    if (timer) clearTimeout(timer);
    end();
  };
}

/** How often it is asked again while it says no volume, each wait twice the
 *  last: over two minutes in all. */
const ASKS = 8;
/** What changes in one go (a headset that arrives) is read together. */
const SETTLE_MS = 100;

/** The kinds of parts, and `pactl`'s words for each. */
const PARTS = {
  output: { list: "sinks", name: "sink" },
  input: { list: "sources", name: "source" },
  program: { list: "sink-inputs", name: "sink-input" },
} as const;

/** Asks for the volume the first time it is read: until the answer comes
 *  there is none, and then the listeners hear it. An app that starts with the
 *  session is there before the sound is, so it asks again. `follow` hears
 *  every change of the volume, for the desktop; an app hears what it sets
 *  itself. The devices are followed while something subscribes to them. */
export function openLinuxSound(options: {
  readonly follow: boolean;
  readonly run?: Run;
  readonly changes?: typeof followChanges;
  /** The first wait before asking again. */
  readonly retryMs?: number;
}): SystemSoundHost & { dispose(): void } {
  const { run = runCommand, changes = followChanges, retryMs = 500 } = options;
  const listeners = new Set<() => void>();
  const deviceListeners = new Set<() => void>();
  let again: ReturnType<typeof setTimeout> | null = null;
  let asks = 0;
  let disposed = false;
  let now: SystemVolume | null = null;
  let asked = false;
  let devices: SoundDevices | null = null;
  /** The output the volume is that of. */
  let main: { readonly id: string; readonly balance: number | null } | null = null;
  /** Each part's channels, by `keyOf`. */
  let known: ReadonlyMap<string, readonly string[]> = new Map();
  const keyOf = (part: SoundPart) => `${part.kind} ${part.id}`;

  let reading: Promise<void> | null = null;
  let stale = false;
  let settling: ReturnType<typeof setTimeout> | null = null;
  /** Resolves once all is as it was when it was called, or later. */
  const refresh = () => {
    stale = true;
    return (reading ??= readUntilFresh().finally(() => {
      reading = null;
    }));
  };
  const readUntilFresh = async () => {
    while (stale && !disposed) {
      stale = false;
      const all = deviceListeners.size > 0;
      const list = (of: string) => run(["--format=json", "list", of]);
      const [info, sinks, sources, streams, heard] = await Promise.all([
        run(["--format=json", "info"]),
        list("sinks"),
        all ? list("sources") : "",
        all ? list("sink-inputs") : "",
        all ? list("source-outputs") : "",
      ]);
      // What is being set now is newer than the answer; it is read after.
      if (sending.size > 0) {
        stale = true;
        await Promise.all([...sending.values()].map((each) => each.done));
        continue;
      }
      // Too slow to answer is no news.
      if (
        info === null ||
        sinks === null ||
        sources === null ||
        streams === null ||
        heard === null
      ) {
        if (!now) askAgain();
        continue;
      }
      take(info, sinks, all && { sources, streams, heard });
    }
  };
  const askAgain = () => {
    if (asks >= ASKS || again || disposed) return;
    again = setTimeout(
      () => {
        again = null;
        void refresh();
      },
      retryMs * 2 ** asks++,
    );
    again.unref();
  };
  const take = (
    info: string,
    sinks: string,
    all: false | { readonly sources: string; readonly streams: string; readonly heard: string },
  ): void => {
    const about = parsed(info);
    const server = isRecord(about) ? about : null;
    const outputs = parseDevices(sinks, word(server?.["default_sink_name"]), OUTPUTS);
    const kinds = {
      output: sinks,
      input: all ? all.sources : "",
      program: all ? all.streams : "",
    };
    known = new Map(
      (["output", "input", "program"] as const).flatMap((kind) =>
        records(parsed(kinds[kind])).map((each) => {
          const id = kind === "program" ? String(each["index"]) : word(each["name"]);
          return [keyOf({ kind, id }), channels(each)] as const;
        }),
      ),
    );
    const chosen = outputs.find((each) => each.chosen);
    main = chosen ? { id: chosen.id, balance: chosen.level.balance } : null;
    volumeIs(chosen ? { volume: chosen.level.volume, muted: chosen.level.muted } : null);
    if (chosen) asks = 0;
    else askAgain();
    if (!all) return;
    devicesAre(
      server && {
        outputs,
        inputs: parseDevices(all.sources, word(server["default_source_name"]), INPUTS),
        programs: parsePrograms(all.streams),
        listening: parseListening(all.heard, all.sources),
      },
    );
  };
  const volumeIs = (next: SystemVolume | null) => {
    if (next?.volume === now?.volume && next?.muted === now?.muted) return;
    now = next;
    for (const listener of listeners) listener();
  };
  const devicesAre = (next: SoundDevices | null) => {
    if (JSON.stringify(next) === JSON.stringify(devices)) return;
    devices = next;
    for (const listener of deviceListeners) listener();
  };

  // A drag sets a level many times a second: only the newest is sent.
  const sending = new Map<string, { next: string[] | null; done: Promise<void> }>();
  const send = (what: string, args: string[]) => {
    const running = sending.get(what);
    if (running) {
      running.next = args;
      return;
    }
    const begun: { next: string[] | null; done: Promise<void> } = {
      next: args,
      done: Promise.resolve(),
    };
    sending.set(what, begun);
    begun.done = (async () => {
      while (begun.next) {
        const next = begun.next;
        begun.next = null;
        // A name may begin as an option does.
        await run(["--", ...next]);
      }
      sending.delete(what);
    })();
  };
  const setVolume = (part: SoundPart, level: SoundLevel) => {
    const { name } = PARTS[part.kind];
    const each = channelVolumes(known.get(keyOf(part)) ?? [], level);
    send(`${keyOf(part)} volume`, [
      `set-${name}-volume`,
      part.id,
      ...(each.length ? each : [String(Math.round(level.volume * FULL))]),
    ]);
  };
  const setMute = (part: SoundPart, muted: boolean) => {
    // Apart from the volume: a drag that comes off mute sets both.
    send(`${keyOf(part)} mute`, [`set-${PARTS[part.kind].name}-mute`, part.id, muted ? "1" : "0"]);
  };
  const setLevel = (part: SoundPart, change: Partial<SoundLevel>) => {
    if (!devices) return;
    const changed = <Each extends SoundDevice | SoundProgram>(all: readonly Each[]) =>
      all.map((each) => {
        if (each.id !== part.id) return each;
        const level = { ...each.level, ...change };
        if (change.volume !== undefined || change.balance !== undefined) setVolume(part, level);
        if (change.muted !== undefined) setMute(part, change.muted);
        return { ...each, level };
      });
    const { outputs, inputs, programs } = devices;
    const next = {
      ...devices,
      outputs: part.kind === "output" ? changed(outputs) : outputs,
      inputs: part.kind === "input" ? changed(inputs) : inputs,
      programs: part.kind === "program" ? changed(programs) : programs,
    };
    const chosen = next.outputs.find((each) => each.chosen);
    if (chosen) {
      main = { id: chosen.id, balance: chosen.level.balance };
      volumeIs({ volume: chosen.level.volume, muted: chosen.level.muted });
    }
    devicesAre(next);
  };

  let unfollow: (() => void) | null = null;
  const follow = () => {
    const needed = !disposed && (options.follow || deviceListeners.size > 0);
    if (!needed) {
      unfollow?.();
      unfollow = null;
      return;
    }
    unfollow ??= changes((line) => {
      if (disposed) return;
      const heard =
        deviceListeners.size > 0
          ? /' on (sink|sink-input|source|source-output|card|server)\b(?!-)/
          : /' on (sink|card|server)\b(?!-)/;
      if (!heard.test(line)) return;
      settling ??= setTimeout(() => {
        settling = null;
        void refresh();
      }, SETTLE_MS);
    });
  };
  follow();

  const choose = async (kind: "output" | "input", id: string) => {
    await run(["--", `set-default-${PARTS[kind].name}`, id]);
    // The sound server says so a moment after it was told.
    for (let tries = 0; tries < 10; tries++) {
      await refresh();
      const all = kind === "output" ? devices?.outputs : devices?.inputs;
      const wanted = all?.find((each) => each.id === id);
      if (all && !wanted) throw new Error("This device is no longer connected.");
      if (!wanted || wanted.chosen) return;
      await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    }
    throw new Error("Couldn’t switch to this device. Try again.");
  };

  const mainPart = (): SoundPart => ({ kind: "output", id: main?.id ?? "@DEFAULT_SINK@" });
  return {
    read() {
      if (!asked) void refresh();
      asked = true;
      return now;
    },
    set(volume) {
      now = { volume, muted: now?.muted ?? false };
      setVolume(mainPart(), { ...now, balance: main?.balance ?? null });
    },
    setMuted(muted) {
      now = { volume: now?.volume ?? 1, muted };
      setMute(mainPart(), muted);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    devices: () => devices,
    subscribeDevices(listener) {
      deviceListeners.add(listener);
      follow();
      if (deviceListeners.size === 1) void refresh();
      return () => {
        deviceListeners.delete(listener);
        follow();
      };
    },
    chooseOutput: (id) => choose("output", id),
    chooseInput: (id) => choose("input", id),
    setLevel,
    async playTest(id) {
      await run(
        [
          "--playback",
          "--client-name=Yore",
          "--stream-name=Test sound",
          `--device=${id}`,
          "--raw",
          "--format=s16le",
          `--rate=${String(TEST_RATE)}`,
          "--channels=2",
        ],
        testSound(),
      );
    },
    dispose() {
      disposed = true;
      if (again) clearTimeout(again);
      if (settling) clearTimeout(settling);
      listeners.clear();
      deviceListeners.clear();
      follow();
    },
  };
}
