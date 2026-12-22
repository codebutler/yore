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

const run = (args: readonly string[]) =>
  new Promise<string>((resolve) => {
    execFile("wpctl", args, { timeout: 5000 }, (_error, answer) => {
      resolve(answer);
    });
  });

/** Asks for the volume the first time it is read: until the answer comes
 *  there is none, and then the listeners hear it. `follow` keeps `pactl
 *  subscribe` running, for the desktop; an app hears what it sets itself. */
export function openLinuxVolume(options: {
  readonly follow: boolean;
}): SystemVolumeHost & { dispose(): void } {
  const listeners = new Set<() => void>();
  let disposed = false;
  let now: SystemVolume | null = null;
  let asked = false;
  const refresh = async () => {
    const next = parseVolume(await run(["get-volume", SINK]));
    if (disposed) return;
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
      listeners.clear();
      child?.kill();
    },
  };
}
