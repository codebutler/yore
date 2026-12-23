// The computer's volume, kept by PipeWire: read and set with WirePlumber's
// `wpctl`, and followed with `pactl subscribe`, which says each time a sound
// output changes.
import { execFile, spawn } from "node:child_process";
import type { SystemVolume, SystemVolumeHost } from "../../system-volume.ts";

const SINK = "@DEFAULT_AUDIO_SINK@";

/** `wpctl get-volume`'s answer: `Volume: 0.40 [MUTED]`. */
export function parseVolume(answer: string): SystemVolume | null {
  const volume = Number(/^Volume: ([\d.]+)/.exec(answer)?.[1] ?? NaN);
  if (!Number.isFinite(volume)) return null;
  // Above 1 is louder than the hardware's own scale; Yore's stops there.
  return { volume: Math.min(1, volume), muted: answer.includes("[MUTED]") };
}

/** What `wpctl` answers; null when it did not in time. */
const wpctl = (args: readonly string[]) =>
  new Promise<string | null>((resolve) => {
    execFile("wpctl", args, { timeout: 5000 }, (error, answer) => {
      resolve(error?.killed ? null : answer);
    });
  });

/** How often it is asked again while it says no volume, each wait twice the
 *  last: over two minutes in all. */
const ASKS = 8;

/** Asks for the volume the first time it is read: until the answer comes
 *  there is none, and then the listeners hear it. An app that starts with the
 *  session is there before the sound is, so it asks again. `follow` keeps `pactl
 *  subscribe` running, for the desktop; an app hears what it sets itself. */
export function openLinuxVolume(options: {
  readonly follow: boolean;
  readonly run?: typeof wpctl;
  /** The first wait before asking again. */
  readonly retryMs?: number;
}): SystemVolumeHost & { dispose(): void } {
  const { run = wpctl, retryMs = 500 } = options;
  const listeners = new Set<() => void>();
  let again: ReturnType<typeof setTimeout> | null = null;
  let asks = 0;
  let disposed = false;
  let now: SystemVolume | null = null;
  let asked = false;
  const refresh = async () => {
    const answer = await run(["get-volume", SINK]);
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
      await run(next);
    }
    sending = false;
  };
  const child = options.follow ? spawn("pactl", ["subscribe"]) : null;
  child?.on("error", (error) => {
    console.warn(`[volume] changes made elsewhere are not followed: ${error.message}`);
  });
  child?.stdout.on("data", (bytes: Buffer) => {
    if (!disposed && !sending && /'change' on (sink|server)/.test(bytes.toString())) void refresh();
  });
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
      void run(["set-mute", SINK, muted ? "1" : "0"]);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      disposed = true;
      if (again) clearTimeout(again);
      listeners.clear();
      child?.kill();
    },
  };
}
