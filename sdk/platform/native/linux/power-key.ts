// The power key, which logind turns the computer off by. While the desktop
// runs it takes the key from logind and asks the user instead. What takes it is
// a program of its own that ends when it no longer hears from the desktop: one
// that is gone, or hangs, leaves the key to logind.
import { spawn, type ChildProcess } from "node:child_process";
import type { DBusConnection } from "./dbus/connection.ts";
import { readProperties } from "./dbus/objects.ts";

const LOGIN = "org.freedesktop.login1";
/** The key's evdev code. */
export const POWER_KEY = 116;
const INHIBIT = [
  "systemd-inhibit",
  "--what=handle-power-key",
  "--mode=block",
  "--who=Yore",
  "--why=It asks before the computer is turned off",
];

export interface PowerKey {
  /** Whether the key is the desktop's to answer now. */
  held(): boolean;
  dispose(): void;
}

export function holdPowerKey(
  bus: DBusConnection,
  options: {
    /** What runs the program with the key taken. */
    readonly inhibit?: readonly string[];
    /** How often the desktop says that it runs. */
    readonly beatMs?: number;
    /** How long without that is a desktop that hangs. */
    readonly silenceSec?: number;
    /** How soon it is tried again after it ended, or was refused. */
    readonly againMs?: { readonly ended: number; readonly refused: number };
  } = {},
): PowerKey {
  const { inhibit = INHIBIT, beatMs = 3000, silenceSec = 10 } = options;
  const { againMs = { ended: 1000, refused: 60_000 } } = options;
  let child: ChildProcess | null = null;
  let holds = false;
  let disposed = false;
  let again: ReturnType<typeof setTimeout> | undefined;

  const take = () => {
    if (disposed) return;
    const [program = "", ...args] = [
      ...inhibit,
      "bash",
      "-c",
      `echo; while read -rt ${String(silenceSec)}; do :; done`,
    ];
    const mine = spawn(program, args, { stdio: ["pipe", "pipe", "ignore"] });
    child = mine;
    let held = false;
    let over = false;
    const ended = () => {
      if (over) return;
      over = true;
      if (child !== mine) return;
      child = null;
      holds = false;
      if (!disposed) again = setTimeout(take, held ? againMs.ended : againMs.refused);
    };
    // It says a line once it has the key.
    mine.stdout.once("data", () => {
      if (child === mine) held = holds = true;
    });
    mine.stdin.on("error", () => {});
    mine.on("error", ended);
    mine.on("exit", ended);
  };
  const beat = setInterval(() => child?.stdin?.write("\n"), beatMs);
  // Set to anything else, it is as the user of this computer wants it.
  readProperties(bus, LOGIN, "/org/freedesktop/login1", `${LOGIN}.Manager`).then(
    (manager) => {
      if (manager["HandlePowerKey"] === "poweroff") take();
    },
    (error: unknown) => {
      console.warn("[linux] the power key is logind's:", String(error));
    },
  );
  return {
    held: () => holds,
    dispose() {
      disposed = true;
      holds = false;
      clearInterval(beat);
      clearTimeout(again);
      child?.stdin?.end();
      child = null;
    },
  };
}
