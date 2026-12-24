// Programs that use the desktop for the user, or for someone else
// (`org.freedesktop.impl.portal.RemoteDesktop`): the user is asked by the
// program's name, an icon stands in the tray for as long as it lasts, and what
// the program does comes in where a visitor's input does, by the visitors' gate
// (visitor-gate.ts): never on a locked or a dark screen, under a saver, or while
// a password is asked for. One program at a time. It comes over D-Bus, a call for
// each thing it does, or over a connection of its own (`ConnectToEIS`, eis.ts).
import { createHash, randomBytes } from "node:crypto";
import { Color, Menu } from "../../../sdk/gui/toolkit.ts";
import type { DesktopRect } from "../../../sdk/platform/desktop-area.ts";
import {
  DBusError,
  type DBusConnection,
  type DBusInterface,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { list, number, properties, text } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import { Variant, type DBusValue } from "../../../sdk/platform/native/linux/dbus/wire.ts";
import type {
  EisConnection,
  EisDevices,
  EisEvent,
  OpenEis,
} from "../../../sdk/platform/native/linux/eis.ts";
import type { LinuxKeyboard } from "../../../sdk/platform/native/linux/keyboard.ts";
import type { NativeSkiaEvent } from "../../../sdk/platform/native/skia/objects.ts";
import type { NeverAgain } from "../../../sdk/system/dialog/internal/ask-to-allow.ts";
import type { TrayIconSpec } from "../../../sdk/system/tray.ts";
import type { PortalCast } from "./capture-portal.ts";
import type { Share } from "./capture.ts";
import {
  CANCELLED,
  DONE,
  FAILED,
  NOTHING,
  refused,
  runRequest,
  type PortalAnswer,
} from "./portal-request.ts";
import { fromPortal, type PortalSession, type PortalSessions } from "./portal-session.ts";
import { areaOf, createProgramInput } from "./program-input.ts";
import type { ProgramQuestions } from "./program-questions.ts";
import { createRemoteInput, type VisitorInput } from "./remote-input.ts";
import { chordOf } from "./shortcut-chords.ts";
import type { AskedVisit, Shown } from "./visit-question.ts";
import type { VisitorGate } from "./visitor-gate.ts";

const PORTAL = "org.freedesktop.impl.portal.RemoteDesktop";
const [KEYBOARD, POINTER, TOUCH] = [1, 2, 4];
const DEVICES = KEYBOARD | POINTER | TOUCH;
/** `persist_mode`: until the user takes it back. */
const FOR_GOOD = 2;
/** What a program is given to come back without a question, by its maker and
 *  the version of its form. */
const [MAKER, FORM] = ["Yore", 1];
/** Ends it, whatever the program does meanwhile. The Remote Desktop viewer
 *  has the same keys for leaving its picture. */
const ENOUGH = "ctrl+alt+home";
const ICON = "program-control";
const [MOTION, KEY_DOWN, KEY_UP, TEXT] = [2, 6, 7, 8];

/** No program means to go farther at once, in pixels, or to turn a wheel more. */
const [FARTHEST, MOST_CLICKS] = [100_000, 100];

const within = (value: number, most: number) => Math.min(Math.max(value, -most), most);

/** What a program gives with a call of this signature, one letter for each: a
 *  double may be no number at all on the bus, or beyond any desktop, and would
 *  be the pointer's place. Null when it is none. */
function measured(signature: string, args: readonly DBusValue[]): readonly DBusValue[] | null {
  const given = args.map((value, at) =>
    signature[at] === "d" && typeof value === "number" && !Number.isNaN(value)
      ? within(value, FARTHEST)
      : value,
  );
  return given.some(Number.isNaN) ? null : given;
}

/** What the user allowed for good, as the program brings it back. */
interface Remembered {
  /** A secret that only the portal and the program's own settings have. */
  readonly secret: string;
  readonly devices: number;
  /** The screen it saw, by its name; "" for none. Never a window: those are
   *  numbered anew each time the desktop starts. */
  readonly seen: string;
}

interface Session {
  readonly opened: PortalSession;
  /** The portal's connection, the only one it is used over. */
  readonly by: string;
  devices: number;
  /** The program would like to come back without a question. */
  lasts: boolean;
  before: Remembered | null;
  started: boolean;
  /** What stands for it in Settings, when it was allowed for good. */
  kept: string | null;
  /** What it sees, by the number of the stream. */
  readonly streams: Map<number, Share>;
  /** Where its input comes over a connection of its own: then no other way. */
  own: {
    readonly connection: EisConnection;
    said: string;
    /** Its numbers of the fingers that are down, which may be any. */
    readonly fingers: (number | undefined)[];
  } | null;
}

export interface ProgramControl {
  readonly visitor: VisitorInput;
  /** True: the event was the user's, to end it. */
  take(event: Pick<NativeSkiaEvent, "values">): boolean;
  portal(
    bus: DBusConnection,
    parts: { readonly sessions: PortalSessions; readonly cast: PortalCast },
  ): readonly DBusInterface[];
  dispose(): void;
}

const uint = (value: number) => new Variant("u", value);

/** What of the screen may be remembered: a whole one. */
const lastingId = (id: string) => (id.startsWith("screen:") ? id : "");

function remembered(value: DBusValue | undefined): Remembered | null {
  const [maker, form, held] = list(value);
  if (maker !== MAKER || form !== FORM || !(held instanceof Variant)) return null;
  const [secret, devices, seen] = list(held.value);
  if (!text(secret)) return null;
  return { secret: text(secret), devices: number(devices), seen: lastingId(text(seen)) };
}

export function createProgramControl(options: {
  readonly gate: Pick<VisitorGate, "visiting" | "onChange" | "keepPrivate">;
  readonly keyboard: Pick<LinuxKeyboard, "types" | "place" | "keymap" | "layout">;
  screens(): readonly DesktopRect[];
  /** The monitors, or what the keyboards type, may have changed. */
  onDevicesChange(listener: () => void): () => void;
  readonly openEis: OpenEis;
  pointer(): { readonly x: number; readonly y: number } | null;
  /** There is something to ask `visitor` for. */
  wake(): void;
  /** What the user knows program `app` as. */
  nameOf(app: string): string;
  /** Someone at another computer uses the desktop: they do not answer for the
   *  user who sits here. */
  visited(): boolean;
  ask(question: Shown, signal: AbortSignal): AskedVisit;
  /** When a program may have the user asked. */
  readonly questions: ProgramQuestions;
  /** What the user allowed for good, by the digest of what the program brings
   *  back; Settings may have made a "never" of it, or have forgotten it (null). */
  readonly saved: {
    get(digest: string): Promise<"always" | "never" | null>;
    /** `instead`: the one it takes the place of. */
    allow(digest: string, name: string, instead: string | null): Promise<void>;
    onChange(listener: () => void): () => void;
  };
  readonly tray: { add(icon: TrayIconSpec): void; remove(id: string): void };
  notify(text: string): void;
  /** A key went down or up that programs do not hear. */
  keyTaken(evdev: number, down: boolean, time: number): void;
}): ProgramControl {
  const { gate } = options;
  /** The program that uses the desktop. */
  let current: Session | null = null;
  let asking = false;
  /** The key that ended it, until it is up. */
  let ending = 0;
  let typed = false;

  const remote = createRemoteInput({
    gate,
    area: () => areaOf(options.screens()),
    wake: () => {
      options.wake();
    },
    ended() {
      current?.opened.close();
    },
    beside: true,
    released() {
      input.released();
    },
  });
  const input = createProgramInput({
    input: remote.input,
    keyboard: options.keyboard,
    screens: () => options.screens(),
    pointer: () => options.pointer(),
  });

  const devicesOf = (session: Session): EisDevices => {
    const screens = options.screens();
    const all = areaOf(screens);
    return {
      allowed: session.devices,
      on: gate.visiting() === "yes",
      screens: screens.map(({ left, top, width, height }) => ({
        x: Math.round(left - all.left),
        y: Math.round(top - all.top),
        width: Math.round(width),
        height: Math.round(height),
      })),
      keymap: options.keyboard.keymap(),
      layout: options.keyboard.layout(),
    };
  };
  /** Tells the program that is connected what it has now, if that is new. */
  const sayDevices = () => {
    const own = current?.own;
    if (!current || !own) return;
    const devices = devicesOf(current);
    const said = JSON.stringify(devices);
    if (said === own.said) return;
    own.said = said;
    own.connection.say(devices);
  };
  const stops = [gate.onChange(sayDevices), options.onDevicesChange(sayDevices)];

  /** Does what `session`'s own connection brings. */
  function hearsOwn(session: Session, fingers: (number | undefined)[]): (event: EisEvent) => void {
    const slotOf = (finger: number) => {
      const known = fingers.indexOf(finger);
      if (known >= 0) return known;
      const free = fingers.indexOf(undefined);
      const slot = free < 0 ? fingers.length : free;
      fingers[slot] = finger;
      return slot;
    };
    const onDesktop = (x: number, y: number) => {
      const { left, top } = areaOf(options.screens());
      return { x: left + x, y: top + y };
    };
    return (event) => {
      if (session !== current) return;
      if (event.type === "letGo") {
        fingers.length = 0;
        input.letGo();
        return;
      }
      if (gate.visiting() !== "yes") return;
      if (event.type === "button") input.button(event.number, event.down);
      else if (event.type === "key") input.key(event.number, event.down);
      else if (event.type === "finger" && !event.at) {
        const slot = fingers.indexOf(event.number);
        if (slot < 0) return;
        fingers[slot] = undefined;
        input.finger(slot, null);
      } else {
        const at = event.type === "finger" ? event.at : event;
        const [x, y] = at ? (measured("dd", [at.x, at.y]) ?? []) : [];
        if (typeof x !== "number" || typeof y !== "number") return;
        if (event.type === "finger") input.finger(slotOf(event.number), onDesktop(x, y));
        else if (event.type === "move") input.move(x, y);
        else if (event.type === "moveTo") input.moveTo(onDesktop(x, y));
        else if (event.type === "wheel")
          input.wheel(within(x, MOST_CLICKS), within(y, MOST_CLICKS));
        else input.scroll(x, y);
      }
    };
  }

  /** Of all of it: what it may use and see is not for the program's settings to
   *  say, wherever they are kept. */
  const digestOf = ({ secret, devices, seen }: Remembered) =>
    createHash("sha256")
      .update(JSON.stringify([secret, devices, seen]))
      .digest("hex");
  // Never, in Settings, is for the one that uses the desktop now too.
  const unfollow = options.saved.onChange(() => {
    const session = current;
    if (!session?.kept) return;
    options.saved.get(session.kept).then(
      (saved) => {
        if (saved === "never") session.opened.close();
      },
      (error: unknown) => {
        console.warn("[portal] what is allowed for good:", String(error));
      },
    );
  });
  /** Without a name of its own a program cannot be told from another. */
  const canLast = (session: Session) => session.lasts && session.opened.app !== "";

  function begin(session: Session, name: string) {
    current = session;
    session.opened.ended.addEventListener("abort", () => {
      if (current !== session) return;
      current = null;
      session.own?.connection.close();
      remote.stop();
      options.tray.remove(ICON);
    });
    remote.start();
    options.tray.add({
      id: ICON,
      icon: "px-mouse",
      label: `${name} controls this screen`,
      color: Color.danger,
      attention: true,
      menu: new Menu(`${name} controls this screen`).add(
        new Menu("Stop Control").shortcutHint("Ctrl+Alt+Home").onClick(() => {
          session.opened.close();
        }),
      ),
    });
  }

  /** The user's answer; false for a no, null when nobody could be asked. */
  async function ask(
    session: Session,
    name: string,
    over: AbortSignal,
    neverAgain: NeverAgain | undefined,
  ) {
    // It may have waited for another question of the program's.
    if (options.visited() || gate.visiting() === "no") return null;
    const away = new AbortController();
    const signal = AbortSignal.any([over, away.signal]);
    // Whoever sees the desktop from elsewhere does not see this, nor answer it;
    // they may take it away, when nobody is here to answer.
    const letGo = gate.keepPrivate(() => {
      away.abort();
    });
    const lasts = canLast(session);
    const { answer, gone } = options.ask(
      {
        title: "Remote Control",
        message: `Allow ${name} to control this computer?\n\nIt can do anything you can.`,
        lasting: { always: lasts, block: false },
        neverAgain,
      },
      signal,
    );
    const taken = new Promise<null>((resolve) => {
      signal.addEventListener("abort", () => {
        resolve(null);
      });
    });
    try {
      const said = await Promise.race([answer, taken]);
      return said === "once" || said === "always" ? said : false;
    } finally {
      letGo(gone);
    }
  }

  async function start(session: Session, cast: PortalCast, closed: AbortSignal) {
    const { opened } = session;
    const name = options.nameOf(opened.app);
    const sees = cast.wants(opened);
    const signal = AbortSignal.any([closed, opened.ended]);
    const { before } = session;
    const brought = before && canLast(session) ? digestOf(before) : null;
    const saved = brought && (await options.saved.get(brought));
    if (saved === "never") return null;
    // Not for more than was allowed then.
    const known =
      before !== null &&
      saved === "always" &&
      (session.devices & ~before.devices) === 0 &&
      (!sees || before.seen !== "");
    const answer = known
      ? "always"
      : await options.questions.ask({ app: opened.app, name }, signal, (neverAgain) =>
          ask(session, name, signal, neverAgain),
        );
    if (!answer) return null;
    const shown = sees
      ? await cast.start(opened, { name, closed, ...(known ? { again: before.seen } : {}) })
      : null;
    // It may have been locked meanwhile, or have ended.
    const over = () => {
      if ((!sees || shown) && !signal.aborted && gate.visiting() !== "no") return false;
      shown?.share.stop();
      return true;
    };
    if (over()) return null;
    let lasting: Remembered | null = null;
    if (answer === "always") {
      const secret = before && saved ? before.secret : randomBytes(32).toString("hex");
      const devices = known ? before.devices : session.devices;
      const seen = shown ? lastingId(shown.share.id) : known ? before.seen : "";
      lasting = { secret, devices, seen };
      const digest = digestOf(lasting);
      // (Another screen may have been chosen, though it was known.)
      if (!known || digest !== brought)
        await options.saved.allow(digest, name, saved ? brought : null);
      session.kept = digest;
      if (over()) return null;
    }
    if (shown) session.streams.set(shown.share.node, shown.share);
    if (known) options.notify(`${name} is controlling this computer. Press Ctrl+Alt+Home to stop.`);
    begin(session, name);
    return { streams: shown?.streams ?? null, lasting };
  }

  return {
    visitor: {
      here(event) {
        if (current && event.values[0] === MOTION) input.forgetPlace();
        remote.here(event);
      },
      events: () => remote.events(),
      end: () => {
        remote.end();
      },
      active: () => remote.active(),
    },
    take({ values }) {
      const [kind = 0, time = 0] = values;
      const evdev = values[13] ?? 0;
      if (kind === TEXT) return typed;
      if (kind === KEY_UP && ending && evdev === ending) {
        ending = 0;
        typed = false;
        options.keyTaken(evdev, false, time);
        return true;
      }
      if (kind !== KEY_DOWN) return false;
      typed = ending !== 0 && evdev === ending;
      if (typed) return true;
      if (!current || chordOf(values) !== ENOUGH) return false;
      typed = true;
      ending = evdev;
      options.keyTaken(evdev, true, time);
      current.opened.close();
      return true;
    },
    portal(bus, { sessions, cast }) {
      const known = new Map<string, Session>();
      const of = (path: DBusValue | undefined, by: string | undefined) => {
        const session = known.get(text(path));
        return session && session.by === by ? session : null;
      };
      /** Something the program does with one of `devices`. */
      const does = (
        signature: string,
        devices: number,
        act: (session: Session, args: readonly DBusValue[]) => void,
      ) => ({
        in: `oa{sv}${signature}`,
        out: "",
        call(args: readonly DBusValue[], { sender }: { readonly sender?: string }) {
          const session = of(args[0], sender);
          if (!session || session !== current || !(session.devices & devices))
            throw refused("This session does not use the desktop");
          if (session.own) throw refused("This session has a connection of its own for that");
          const given = measured(signature, args.slice(2));
          if (!given)
            throw new DBusError("org.freedesktop.DBus.Error.InvalidArgs", "That is no number");
          // While it waits nothing it does counts, nor is remembered as held.
          if (gate.visiting() === "yes") act(session, given);
          return undefined;
        },
      });
      /** The place on the desktop of one in a stream. */
      const placed = (
        session: Session,
        stream: DBusValue | undefined,
        x: DBusValue | undefined,
        y: DBusValue | undefined,
      ) => {
        const rect = session.streams.get(number(stream))?.place();
        if (!rect) return null;
        const inside = (at: number, size: number) => Math.min(Math.max(at, 0), size - 1);
        return {
          x: rect.left + inside(number(x), rect.width),
          y: rect.top + inside(number(y), rect.height),
        };
      };
      const touched = (session: Session, [stream, slot, x, y]: readonly DBusValue[]) => {
        const at = placed(session, stream, x, y);
        if (at) input.finger(number(slot), at);
      };
      return [
        {
          name: PORTAL,
          properties: {
            AvailableDeviceTypes: { signature: "u", read: () => DEVICES },
            version: { signature: "u", read: () => 2 },
          },
          methods: {
            CreateSession: {
              in: "oosa{sv}",
              out: "ua{sv}",
              async call([, path, app], { sender }) {
                const by = await fromPortal(bus, sender);
                const opened = sessions.open(text(path), text(app));
                if (!opened) return [FAILED, NOTHING];
                known.set(opened.path, {
                  opened,
                  by,
                  devices: DEVICES,
                  lasts: false,
                  before: null,
                  started: false,
                  kept: null,
                  streams: new Map(),
                  own: null,
                });
                opened.ended.addEventListener("abort", () => {
                  known.delete(opened.path);
                });
                return [DONE, new Map([["session_id", new Variant("s", opened.path)]])];
              },
            },
            SelectDevices: {
              in: "oosa{sv}",
              out: "ua{sv}",
              call([, path, , given], { sender }) {
                const session = of(path, sender);
                if (!session || session.started) return [FAILED, NOTHING];
                const asked = properties(given);
                session.devices = number(asked["types"]) & DEVICES || DEVICES;
                session.lasts = number(asked["persist_mode"]) === FOR_GOOD;
                session.before = remembered(asked["restore_data"]);
                return [DONE, NOTHING];
              },
            },
            Start: {
              in: "oossa{sv}",
              out: "ua{sv}",
              call([handle, path], { sender }) {
                const session = of(path, sender);
                if (!session || session.started) return [FAILED, NOTHING];
                session.started = true;
                // Nobody is here to answer, or another has the desktop.
                if (current || asking || options.visited() || gate.visiting() === "no")
                  return [CANCELLED, NOTHING];
                asking = true;
                return runRequest(bus, handle, "the desktop", async (closed) => {
                  const begun = await start(session, cast, closed);
                  if (!begun) return [CANCELLED, NOTHING];
                  const { lasting, streams } = begun;
                  const results: [string, Variant][] = [
                    ["devices", uint(session.devices)],
                    ["clipboard_enabled", new Variant("b", false)],
                    ["persist_mode", uint(lasting ? FOR_GOOD : 0)],
                  ];
                  if (streams) results.push(["streams", streams]);
                  if (lasting) {
                    const { secret, devices, seen } = lasting;
                    const held = new Variant("(sus)", [secret, devices, seen]);
                    results.push(["restore_data", new Variant("(suv)", [MAKER, FORM, held])]);
                  }
                  return [DONE, new Map(results)] satisfies PortalAnswer;
                }).finally(() => {
                  asking = false;
                });
              },
            },
            NotifyPointerMotion: does("dd", POINTER, (_, [dx, dy]) => {
              input.move(number(dx), number(dy));
            }),
            NotifyPointerMotionAbsolute: does("udd", POINTER, (session, [stream, x, y]) => {
              const at = placed(session, stream, x, y);
              if (at) input.moveTo(at);
            }),
            NotifyPointerButton: does("iu", POINTER, (_, [button, state]) => {
              input.button(number(button), number(state) === 1);
            }),
            NotifyPointerAxis: does("dd", POINTER, (_, [dx, dy]) => {
              if (number(dx) || number(dy)) input.scroll(number(dx), number(dy));
            }),
            NotifyPointerAxisDiscrete: does("ui", POINTER, (_, [axis, steps]) => {
              const clicks = within(number(steps), MOST_CLICKS);
              if (number(axis) === 0) input.wheel(0, clicks);
              else input.wheel(clicks, 0);
            }),
            NotifyKeyboardKeycode: does("iu", KEYBOARD, (_, [key, state]) => {
              input.key(number(key), number(state) === 1);
            }),
            NotifyKeyboardKeysym: does("iu", KEYBOARD, (_, [symbol, state]) => {
              input.symbol(number(symbol) >>> 0, number(state) === 1);
            }),
            NotifyTouchDown: does("uudd", TOUCH, touched),
            NotifyTouchMotion: does("uudd", TOUCH, touched),
            NotifyTouchUp: does("u", TOUCH, (_, [slot]) => {
              input.finger(number(slot), null);
            }),
            ConnectToEIS: {
              in: "osa{sv}",
              out: "h",
              call([path], { sender }) {
                const session = of(path, sender);
                if (!session || session !== current)
                  throw refused("This session does not use the desktop");
                if (session.own) throw refused("This session has its connection already");
                try {
                  const devices = devicesOf(session);
                  const fingers: (number | undefined)[] = [];
                  const connection = options.openEis(devices, hearsOwn(session, fingers), () => {
                    session.opened.close();
                  });
                  session.own = { connection, said: JSON.stringify(devices), fingers };
                  return [connection.file];
                } catch (error) {
                  console.warn("[portal] no connection for a program's input:", String(error));
                  throw new DBusError(
                    "org.freedesktop.DBus.Error.NotSupported",
                    "Yore takes input over D-Bus alone here",
                  );
                }
              },
            },
          },
        },
      ];
    },
    dispose() {
      unfollow();
      for (const stop of stops) stop();
      current?.own?.connection.close();
      remote.dispose();
    },
  };
}
