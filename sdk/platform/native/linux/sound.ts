// The computer's sound, kept by PipeWire: its volume, read and set with
// WirePlumber's `wpctl`; what it plays through, read and chosen with `pactl`;
// and every change of either, which `pactl subscribe` says.
import { execFile, spawn } from "node:child_process";
import { isRecord } from "../../../std/record.ts";
import type {
  SoundDevice,
  SoundDevices,
  SystemSoundHost,
  SystemVolume,
} from "../../system-sound.ts";

const SINK = "@DEFAULT_AUDIO_SINK@";

/** `wpctl get-volume`'s answer: `Volume: 0.40 [MUTED]`. */
export function parseVolume(answer: string): SystemVolume | null {
  const volume = Number(/^Volume: ([\d.]+)/.exec(answer)?.[1] ?? NaN);
  if (!Number.isFinite(volume)) return null;
  // Above 1 is louder than the hardware's own scale; Yore's stops there.
  return { volume: Math.min(1, volume), muted: answer.includes("[MUTED]") };
}

const records = (value: unknown): readonly Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];
const word = (value: unknown) => (typeof value === "string" ? value : "");
const parsed = (json: string): unknown => {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
};

/** What stands in for an output where there is none. */
const NOTHING = "auto_null";

/** The outputs `pactl` lists, `info` saying which is in use. One with nothing
 *  plugged into it (a screen's, the headphones' socket) is none. */
export function parseOutputs(sinks: string, info: string): readonly SoundDevice[] {
  const about = parsed(info);
  const chosen = isRecord(about) ? word(about["default_sink_name"]) : "";
  return records(parsed(sinks)).flatMap((sink) => {
    const id = word(sink["name"]);
    if (!id || id === NOTHING) return [];
    const ports = records(sink["ports"]);
    const away =
      ports.length > 0 && ports.every((each) => each["availability"] === "not available");
    if (away && id !== chosen) return [];
    const about = isRecord(sink["properties"]) ? sink["properties"] : {};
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
        ? "Built-in speakers"
        : builtIn && kind === "headphones"
          ? "Headphones"
          : word(sink["description"]) || id;
    return [{ id, label, kind, builtIn, bluetooth, chosen: id === chosen }];
  });
}

type Run = (command: "wpctl" | "pactl", args: readonly string[]) => Promise<string | null>;

/** `pactl` says what happened in the user's language otherwise. */
const plain = () => ({ ...process.env, LC_ALL: "C.UTF-8" });

/** What the command answers; null when it did not in time. */
const runCommand: Run = (command, args) =>
  new Promise((resolve) => {
    execFile(command, args, { timeout: 5000, env: plain() }, (error, answer) => {
      resolve(error?.killed ? null : answer);
    });
  });

/** How long after it ended `pactl subscribe` is started again. */
const AGAIN_MS = 5000;

/** Hears each line of `pactl subscribe`; returns its stop. */
function followChanges(heard: (line: string) => void): () => void {
  let stopped = false;
  let child: ReturnType<typeof spawn> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const start = () => {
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
      timer = setTimeout(() => {
        start();
        heard("Event 'change' on server");
      }, AGAIN_MS);
      timer.unref();
    });
  };
  start();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    child?.kill();
  };
}

/** How often it is asked again while it says no volume, each wait twice the
 *  last: over two minutes in all. */
const ASKS = 8;
/** What changes in one go (a headset that arrives) is read together. */
const SETTLE_MS = 100;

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
  let again: ReturnType<typeof setTimeout> | null = null;
  let asks = 0;
  let disposed = false;
  let now: SystemVolume | null = null;
  let asked = false;
  const refresh = async () => {
    const answer = await run("wpctl", ["get-volume", SINK]);
    if (disposed) return;
    const next = answer === null ? now : parseVolume(answer);
    if (again) clearTimeout(again);
    again = null;
    if (next && answer !== null) asks = 0;
    else if (asks < ASKS) {
      again = setTimeout(() => void refresh(), retryMs * 2 ** asks++);
      again.unref();
    }
    if (next?.volume === now?.volume && next?.muted === now?.muted) return;
    now = next;
    for (const listener of listeners) listener();
  };
  // A drag sets the volume many times a second: only the newest is sent.
  let wanted: string[] | null = null;
  let sending = false;
  const send = async (args: string[]) => {
    wanted = args;
    if (sending) return;
    sending = true;
    while (wanted) {
      const next = wanted;
      wanted = null;
      await run("wpctl", next);
    }
    sending = false;
  };

  const deviceListeners = new Set<() => void>();
  let devices: SoundDevices | null = null;
  let reading: Promise<void> | null = null;
  let stale = false;
  let settling: ReturnType<typeof setTimeout> | null = null;
  /** Resolves once they are as they were when it was called, or later. */
  const readDevices = () => {
    stale = true;
    return (reading ??= readUntilFresh().finally(() => {
      reading = null;
    }));
  };
  const readUntilFresh = async () => {
    while (stale && !disposed) {
      stale = false;
      const [sinks, info] = await Promise.all([
        run("pactl", ["--format=json", "list", "sinks"]),
        run("pactl", ["--format=json", "info"]),
      ]);
      // Too slow to answer is no news.
      if (sinks === null || info === null) continue;
      const next = info ? { outputs: parseOutputs(sinks, info) } : null;
      if (JSON.stringify(next) === JSON.stringify(devices)) continue;
      devices = next;
      for (const listener of deviceListeners) listener();
    }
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
      if (options.follow && !sending && /'change' on (sink|server)/.test(line)) void refresh();
      if (deviceListeners.size > 0 && /' on (sink|card|server)\b(?!-)/.test(line))
        settling ??= setTimeout(() => {
          settling = null;
          void readDevices();
        }, SETTLE_MS);
    });
  };
  follow();

  return {
    read() {
      if (!asked) void refresh();
      asked = true;
      return now;
    },
    set(volume) {
      now = { volume, muted: now?.muted ?? false };
      void send(["set-volume", SINK, volume.toFixed(3)]);
    },
    setMuted(muted) {
      now = { volume: now?.volume ?? 1, muted };
      // Not `send`: a drag that comes off mute sets both, and must not lose one.
      void run("wpctl", ["set-mute", SINK, muted ? "1" : "0"]);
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
      if (deviceListeners.size === 1) void readDevices();
      return () => {
        deviceListeners.delete(listener);
        follow();
      };
    },
    async chooseOutput(id) {
      await run("pactl", ["set-default-sink", id]);
      // The sound server says so a moment after it was told.
      for (let tries = 0; tries < 10; tries++) {
        await readDevices();
        const wanted = devices?.outputs.find((each) => each.id === id);
        if (devices && !wanted) throw new Error("It is no longer there.");
        if (!wanted || wanted.chosen) return;
        await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
      }
      throw new Error("The sound does not go there.");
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
