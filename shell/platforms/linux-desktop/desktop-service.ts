// The desktop's side of `computer.yore.Desktop` (desktop-bus.ts).
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { text } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import {
  DESKTOP_BUS,
  DESKTOP_PATH,
  senderPid,
} from "../../../sdk/platform/native/linux/desktop-bus.ts";

const TOKEN_MS = 60_000;

export interface DesktopFocus {
  /** The process of the window the user is in; 0 for the desktop itself. */
  focusedPid(): number;
  /** Brings the program of process `pid` forward, and its next window. */
  raise(pid: number): void;
  /** Lets the program given it bring its window forward. */
  activationToken(): string;
  /** The programs with a window here, by the ids they are known by. */
  programs(): readonly string[];
}

/** Keeps the tokens given out, for a program that hands one back here (one
 *  that was already running) rather than over Wayland. */
export function trackTokens(make: () => string, now: () => number = () => performance.now()) {
  const given = new Map<string, number>();
  return {
    make(): string {
      const token = make();
      for (const [each, at] of given) if (now() - at > TOKEN_MS) given.delete(each);
      if (token) given.set(token, now());
      return token;
    },
    /** Whether `token` was given out and not used yet. */
    take(token: string): boolean {
      const at = given.get(token);
      given.delete(token);
      return at !== undefined && now() - at <= TOKEN_MS;
    },
  };
}

export async function serveDesktop(
  bus: DBusConnection,
  focus: DesktopFocus & { readonly tokens: ReturnType<typeof trackTokens> },
): Promise<() => void> {
  const stop = bus.serve(DESKTOP_PATH, [
    {
      name: DESKTOP_BUS,
      methods: {
        ActivationToken: {
          in: "",
          out: "s",
          async call(_args, { sender }) {
            const pid = await senderPid(bus, sender);
            return [pid > 0 && pid === focus.focusedPid() ? focus.activationToken() : ""];
          },
        },
        Programs: { in: "", out: "as", call: () => [[...new Set(focus.programs())]] },
        Raise: {
          in: "s",
          out: "",
          async call([token], { sender }) {
            if (focus.tokens.take(text(token))) focus.raise(await senderPid(bus, sender));
            return undefined;
          },
        },
      },
    },
  ]);
  if (!(await bus.own(DESKTOP_BUS))) {
    stop();
    throw new Error("Another Yore desktop runs in this session");
  }
  return () => {
    bus.disown(DESKTOP_BUS);
    stop();
  };
}
