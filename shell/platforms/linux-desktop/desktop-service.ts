// The desktop's side of `computer.yore.Desktop` (desktop-bus.ts).
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import type { NoticeLog } from "./notice-log.ts";
import type { ScreenHolder } from "../../../sdk/platform/screen-holders.ts";
import { number, text } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import {
  DESKTOP_BUS,
  DESKTOP_PATH,
  senderPid,
  type PopupRoom,
} from "../../../sdk/platform/native/linux/desktop-bus.ts";
import { isYoreNet } from "../../../sdk/platform/native/linux/yorenet-bus.ts";
import {
  dockAlign,
  dockSide,
  type CoveredSide,
  type WindowGroupPlace,
} from "../../../sdk/platform/window-group.ts";

const BUS = "org.freedesktop.DBus";
const TOKEN_MS = 60_000;
const LONGEST_COPY_S = 600;

export interface DesktopFocus {
  /** The process of the window the user is in; 0 for the desktop itself. */
  focusedPid(): number;
  /** Brings the program of process `pid` forward, with a window that it asks
   *  for or opens, as was asked for at `since` (`performance.now`). */
  raise(pid: number, since: number): void;
  /** Lets the program given it bring its window forward. */
  activationToken(): string;
  /** The window of process `pid` titled `title` is one of a group; `covered`
   *  hears which of its edges another window draws. */
  group(
    pid: number,
    title: string,
    place: WindowGroupPlace,
    covered: (side: CoveredSide) => void,
  ): void;
  /** Until released, a window of process `pid` asks for a permission. */
  askingPermission(pid: number): () => void;
  /** The next window of process `pid` leaves the keyboard where it is. */
  opensInactive(pid: number, title: string): void;
  /** What was copied last is a secret, and leaves the clipboard after `ms`. */
  forgetCopied(ms: number): void;
  /** Asks what to run. */
  run(): void;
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
    /** When `token` was given out; null when it was not, or was used. */
    take(token: string): number | null {
      const at = given.get(token);
      given.delete(token);
      return at !== undefined && now() - at <= TOKEN_MS ? at : null;
    },
  };
}

/** The screen as Yore's own programs may use it. */
export interface DesktopScreen {
  lock(): void;
  /** Plays a saver, as a preview or as the idle desktop would; whether it did. */
  playSaver(id: string, preview: boolean): boolean;
  /** The programs that keep the screen on. */
  holders(): readonly ScreenHolder[];
  onHolders(changed: () => void): () => void;
}

/** The line `yore-netd` has a visitor's picture and input over. */
export interface DesktopVisits {
  /** Whoever said `secret` on it is known now; false when nobody did. */
  claim(secret: string): boolean;
  /** Whether a caller is `yore-netd` (tests run none). */
  readonly trusts?: typeof isYoreNet;
}

/** What else of the desktop is reached over the bus. */
export interface DesktopParts {
  readonly notices: NoticeLog;
  readonly visits: DesktopVisits;
  /** The largest a menu may be on any monitor (desktop-bus.ts). */
  popupRoom(): PopupRoom;
  /** Starts the desktop again, once the user's programs have closed. */
  restart(): void;
  /** Keeps what shows now from whoever looks from another computer. `cancel`
   *  takes it away as the user would. */
  keepPrivate(cancel?: () => void): () => void;
}

export async function serveDesktop(
  bus: DBusConnection,
  focus: DesktopFocus & { readonly tokens: ReturnType<typeof trackTokens> },
  screen: DesktopScreen,
  parts: DesktopParts,
): Promise<() => void> {
  const { notices, visits } = parts;
  /** The programs that show a password, or ask for one. */
  const keeping = new Map<string, { readonly cancels: boolean; release(): void }>();
  /** The programs that ask for a permission. */
  const asking = new Map<string, { release(): void }>();
  const letGo = (name: string) => {
    asking.get(name)?.release();
    asking.delete(name);
    keeping.get(name)?.release();
    keeping.delete(name);
  };
  const unfollow = bus.subscribe(
    { sender: BUS, interface: BUS, member: "NameOwnerChanged" },
    ({ body }) => {
      const [name, , owner] = body ?? [];
      if (owner === "") letGo(text(name));
    },
  );
  const unserve = bus.serve(DESKTOP_PATH, [
    {
      name: DESKTOP_BUS,
      // A grouped window's process, its title and the side it is docked on,
      // where another window draws the edge ("": it draws every one).
      // PrivateCancelled: the program with that name on the bus is to take away
      // what it keeps private.
      signals: {
        EdgeCovered: "uss",
        NoticesChanged: "",
        PrivateCancelled: "s",
        RoomChanged: "",
        ScreenHoldersChanged: "",
      },
      methods: {
        ActivationToken: {
          in: "",
          out: "s",
          async call(_args, { sender }) {
            const pid = await senderPid(bus, sender);
            return [pid > 0 && pid === focus.focusedPid() ? focus.activationToken() : ""];
          },
        },
        // While a program of Yore's asks for a permission: nothing another
        // program or computer sends goes to its windows.
        AskPermission: {
          in: "b",
          out: "",
          async call([on], { sender }) {
            if (!sender || (on === true && asking.has(sender))) return undefined;
            asking.get(sender)?.release();
            asking.delete(sender);
            if (on !== true) return undefined;
            const mine = { release() {} };
            asking.set(sender, mine);
            const pid = await senderPid(bus, sender);
            if (pid > 0 && asking.get(sender) === mine) mine.release = focus.askingPermission(pid);
            return undefined;
          },
        },
        // A program is about to open a window that comes by itself: it does not
        // take the keyboard from the one the user is in.
        OpenInactive: {
          in: "s",
          out: "",
          async call([title], { sender }) {
            const pid = await senderPid(bus, sender);
            if (pid > 0) focus.opensInactive(pid, text(title));
            return undefined;
          },
        },
        // A program's window is one of a group of its own, and docked so.
        GroupWindow: {
          in: "sssbsssbb",
          out: "",
          async call(args, { sender }) {
            const [title, name, group, lead, dockTo, side, align, fitHeight, fitWidth] = args;
            const pid = await senderPid(bus, sender);
            if (pid > 0 && text(group))
              focus.group(
                pid,
                text(title),
                {
                  name: text(name),
                  group: text(group),
                  lead: lead === true,
                  dockTo: text(dockTo) || null,
                  side: dockSide(text(side)),
                  align: dockAlign(text(align)),
                  fitHeight: fitHeight === true,
                  fitWidth: fitWidth === true,
                },
                (covered) => {
                  bus.emit(DESKTOP_PATH, DESKTOP_BUS, "EdgeCovered", {
                    signature: "uss",
                    body: [pid, text(title), covered ?? ""],
                  });
                },
              );
            return undefined;
          },
        },
        ClaimVisit: {
          in: "s",
          out: "b",
          async call([secret], { sender }) {
            const trusted = await (visits.trusts ?? isYoreNet)(bus, sender);
            return [trusted && visits.claim(text(secret))];
          },
        },
        ForgetCopied: {
          in: "u",
          out: "b",
          async call([seconds], { sender }) {
            const pid = await senderPid(bus, sender);
            const mine = pid > 0 && pid === focus.focusedPid();
            if (mine) focus.forgetCopied(Math.min(number(seconds), LONGEST_COPY_S) * 1000);
            return [mine];
          },
        },
        // While a program of the user's shows a secret, or asks for one; and
        // whether it takes that away when it is told to.
        KeepPrivate: {
          in: "bb",
          out: "",
          call([on, cancels], { sender }) {
            if (!sender) return undefined;
            const before = keeping.get(sender);
            const mayCancel = cancels === true;
            if (on !== true) letGo(sender);
            else if (before?.cancels !== mayCancel) {
              const cancel = () => {
                bus.emit(DESKTOP_PATH, DESKTOP_BUS, "PrivateCancelled", {
                  signature: "s",
                  body: [sender],
                });
              };
              keeping.set(sender, {
                cancels: mayCancel,
                release: parts.keepPrivate(mayCancel ? cancel : undefined),
              });
              before?.release();
            }
            return undefined;
          },
        },
        Lock: {
          in: "",
          out: "",
          call() {
            screen.lock();
            return undefined;
          },
        },
        Notices: {
          in: "",
          out: "a(ussssdb)",
          call: () => [
            notices
              .all()
              .map((each) => [
                each.id,
                each.program,
                each.programName,
                each.title,
                each.text,
                each.at,
                each.shown,
              ]),
          ],
        },
        ClearNotices: {
          in: "",
          out: "",
          call() {
            notices.clear();
            return undefined;
          },
        },
        PlaySaver: {
          in: "sb",
          out: "b",
          call: ([id, preview]) => [screen.playSaver(text(id), preview === true)],
        },
        Restart: {
          in: "",
          out: "",
          call() {
            parts.restart();
            return undefined;
          },
        },
        Programs: { in: "", out: "as", call: () => [[...new Set(focus.programs())]] },
        Raise: {
          in: "s",
          out: "",
          async call([token], { sender }) {
            const since = focus.tokens.take(text(token));
            if (since !== null) focus.raise(await senderPid(bus, sender), since);
            return undefined;
          },
        },
        PopupRoom: {
          in: "",
          out: "ii",
          call: () => {
            const { width, height } = parts.popupRoom();
            return [Math.floor(width), Math.floor(height)];
          },
        },
        ScreenHolders: {
          in: "",
          out: "a(ss)",
          call: () => [screen.holders().map(({ who, why }) => [who, why])],
        },
        // The Run key, which the program the user is in had no use for.
        Run: {
          in: "",
          out: "",
          async call(_args, { sender }) {
            const pid = await senderPid(bus, sender);
            if (pid > 0 && pid === focus.focusedPid()) focus.run();
            return undefined;
          },
        },
      },
    },
  ]);
  const stop = () => {
    unserve();
    unfollow();
    for (const name of [...keeping.keys(), ...asking.keys()]) letGo(name);
  };
  if (!(await bus.own(DESKTOP_BUS))) {
    stop();
    throw new Error("Another Yore desktop runs in this session");
  }
  return () => {
    bus.disown(DESKTOP_BUS);
    stop();
  };
}
