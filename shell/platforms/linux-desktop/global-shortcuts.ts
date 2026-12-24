// Keys other programs hear whatever has the keyboard
// (`org.freedesktop.impl.portal.GlobalShortcuts`): a program says what it can
// do, the user gives keys to it (shortcut-question.ts), and it is told of those
// alone. Not on a locked screen, and not while a password is typed.
import type {
  DBusConnection,
  DBusInterface,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { list, properties, text } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import { Variant, type DBusValue } from "../../../sdk/platform/native/linux/dbus/wire.ts";
import { plainText } from "../../../sdk/platform/native/linux/plain-text.ts";
import type { NativeSkiaEvent } from "../../../sdk/platform/native/skia/objects.ts";
import type { NeverAgain } from "../../../sdk/system/dialog/internal/ask-to-allow.ts";
import {
  onShortcutProgramsChange,
  setShortcutProgram,
  shortcutPrograms,
  type ProgramShortcut,
} from "../../../sdk/system/program-shortcuts.ts";
import {
  CANCELLED,
  DONE,
  FAILED,
  NOTHING,
  runRequest,
  type PortalAnswer,
} from "./portal-request.ts";
import { createPortalSessions, fromPortal } from "./portal-session.ts";
import type { ProgramQuestions } from "./program-questions.ts";
import { chordOf, chordOfTrigger, chordText, whyNot } from "./shortcut-chords.ts";

const PORTAL = "org.freedesktop.impl.portal.GlobalShortcuts";
const PATH = "/org/freedesktop/portal/desktop";
const [KEY_DOWN, KEY_UP, TEXT] = [6, 7, 8];
/** No program has as many to do, and nobody reads more. */
const MOST = 40;

export interface ShortcutQuestion {
  /** The program, as the user knows it. */
  readonly name: string;
  readonly shortcuts: readonly ProgramShortcut[];
  /** Why the program cannot have these keys; null when it can. */
  whyNot(keys: string): string | null;
  /** The next keys pressed, which do nothing else. Rejects at `signal`. */
  next(signal: AbortSignal): Promise<string>;
  readonly neverAgain?: NeverAgain | undefined;
}

interface Session {
  readonly path: string;
  /** The portal's connection: the only one it is used over, and that hears of
   *  its keys. */
  readonly by: string;
  readonly app: string;
  readonly ended: AbortSignal;
  /** What it asked to hear; null before it did. */
  ids: ReadonlySet<string> | null;
  /** What one has that no name can be kept for. */
  own: readonly ProgramShortcut[];
  /** The user is asked about its keys anew. */
  configuring: boolean;
}

/** A program's shortcut that was pressed. */
interface Told {
  readonly session: Session;
  readonly id: string;
}

export interface GlobalShortcuts {
  /** True: the event was a shortcut's, and nobody else's. */
  take(event: Pick<NativeSkiaEvent, "values">): boolean;
  portal(bus: DBusConnection): {
    readonly interfaces: readonly DBusInterface[];
    dispose(): void;
  };
}

export function createGlobalShortcuts(options: {
  /** What the user knows program `app` as. */
  nameOf(app: string): string;
  /** Whether the user can be asked something: the screen is not locked. */
  mayAsk(): boolean;
  /** When a program may have the user asked. */
  readonly questions: ProgramQuestions;
  /** Whether what is typed now is nobody's to hear. */
  isSecret(): boolean;
  /** The user's keys for the program; null when it may have none. */
  ask(question: ShortcutQuestion, signal: AbortSignal): Promise<readonly ProgramShortcut[] | null>;
  /** A key went down or up that programs do not hear. */
  keyTaken(evdev: number, down: boolean, time: number): void;
  /** Lets the program bring its window forward. */
  activationToken(): string;
}): GlobalShortcuts {
  const sessions = new Map<string, Session>();
  /** The keys that are down, and who was told. */
  const held = new Map<number, readonly Told[]>();
  let bus: DBusConnection | null = null;
  let typed = false;
  /** Whoever waits for the next keys. */
  let waiting: ((keys: string) => void) | null = null;
  let last: Promise<unknown> = Promise.resolve();

  const allOf = ({ app, own }: Session): readonly ProgramShortcut[] =>
    app ? (shortcutPrograms().find((each) => each.app === app)?.shortcuts ?? []) : own;
  const boundOf = (session: Session) => allOf(session).filter(({ id }) => session.ids?.has(id));
  const said = (shortcuts: readonly ProgramShortcut[]): DBusValue =>
    shortcuts.map(({ id, does, keys }) => [
      id,
      new Map([
        ["description", new Variant("s", does)],
        ["trigger_description", new Variant("s", chordText(keys))],
      ]),
    ]);
  const answer = (shortcuts: readonly ProgramShortcut[]): PortalAnswer => [
    DONE,
    new Map([["shortcuts", new Variant("a(sa{sv})", said(shortcuts))]]),
  ];

  /** Whose the keys are already, but for `session`'s program. */
  const usedBy = (keys: string, session: Session): string | null => {
    const program = shortcutPrograms().find(
      ({ app, shortcuts }) => app !== session.app && shortcuts.some((each) => each.keys === keys),
    );
    if (program) return program.name;
    for (const other of sessions.values())
      if (other !== session && !other.app && other.own.some((each) => each.keys === keys))
        return options.nameOf("");
    return null;
  };
  const ask = async (
    session: Session,
    shortcuts: readonly ProgramShortcut[],
    closed: AbortSignal,
  ): Promise<readonly ProgramShortcut[] | null> => {
    const signal = AbortSignal.any([closed, session.ended]);
    const name = options.nameOf(session.app);
    const given = await options.questions.ask({ app: session.app, name }, signal, (neverAgain) =>
      inTurn(session, name, shortcuts, signal, neverAgain),
    );
    return given || null;
  };
  /** Asks one question after the other, whichever program's: one of them waits
   *  for the next keys. */
  const inTurn = (
    session: Session,
    name: string,
    shortcuts: readonly ProgramShortcut[],
    signal: AbortSignal,
    neverAgain: NeverAgain | undefined,
  ): Promise<readonly ProgramShortcut[] | false | null> => {
    const mine = last.then(async () => {
      if (signal.aborted || !options.mayAsk()) return null;
      const refusal = (keys: string) => {
        const other = usedBy(keys, session);
        return whyNot(keys) ?? (other === null ? null : `${chordText(keys)} is ${other}’s.`);
      };
      const given = await options.ask(
        {
          name,
          neverAgain,
          shortcuts: shortcuts.map((each) =>
            each.keys && refusal(each.keys) ? { ...each, keys: "" } : each,
          ),
          whyNot: refusal,
          next: (until) =>
            new Promise((resolve, reject) => {
              waiting = resolve;
              until.addEventListener(
                "abort",
                () => {
                  if (waiting === resolve) waiting = null;
                  reject(new Error("Nobody waits for the keys any more"));
                },
                { once: true },
              );
            }),
        },
        signal,
      );
      return given ?? false;
    });
    // One that is taken away is never answered; the next still has its turn.
    last = Promise.race([
      mine,
      new Promise((resolve) => {
        signal.addEventListener("abort", resolve, { once: true });
      }),
    ]).catch(() => {});
    return mine;
  };
  const keep = (session: Session, given: readonly ProgramShortcut[]) => {
    const others = allOf(session).filter(({ id }) => !given.some((each) => each.id === id));
    const shortcuts = [...others, ...given];
    if (session.app)
      setShortcutProgram({
        app: session.app,
        name: options.nameOf(session.app),
        shortcuts,
      });
    else session.own = shortcuts;
  };

  const tell = (member: "Activated" | "Deactivated", { session, id }: Told, time: number) => {
    if (session.ended.aborted) return;
    const token = new Variant("s", options.activationToken());
    bus?.emit(
      PATH,
      PORTAL,
      member,
      {
        signature: "osta{sv}",
        body: [
          session.path,
          id,
          Math.max(0, Math.round(time)),
          new Map([["activation_token", token]]),
        ],
      },
      session.by,
    );
  };
  const changed = () => {
    for (const session of sessions.values())
      if (session.ids)
        bus?.emit(
          PATH,
          PORTAL,
          "ShortcutsChanged",
          { signature: "oa(sa{sv})", body: [session.path, said(boundOf(session))] },
          session.by,
        );
  };

  /** What the program can do, and the keys it would like for each. */
  const wanted = (value: DBusValue | undefined): readonly ProgramShortcut[] =>
    list(value).map((each) => {
      const [id, about] = list(each);
      const { description, preferred_trigger: trigger } = properties(about);
      return {
        id: text(id),
        does: plainText(text(description), 80) || plainText(text(id), 80),
        keys: chordOfTrigger(text(trigger)),
      };
    });

  return {
    take({ values }) {
      const [kind = 0, time = 0] = values;
      if (kind === TEXT) return typed;
      const evdev = values[13] ?? 0;
      if (kind === KEY_UP) {
        const was = held.get(evdev);
        if (!was) return false;
        held.delete(evdev);
        options.keyTaken(evdev, false, time);
        for (const each of was) tell("Deactivated", each, time);
        return true;
      }
      if (kind !== KEY_DOWN) return false;
      typed = false;
      if (values[9]) {
        typed = held.has(evdev);
        return typed;
      }
      const keys = chordOf(values);
      if (!keys) return false;
      const waits = waiting;
      const to =
        waits || options.isSecret()
          ? []
          : [...sessions.values()].flatMap((session) =>
              boundOf(session)
                .filter((each) => each.keys === keys)
                .map(({ id }) => ({ session, id })),
            );
      if (!waits && !to.length) return false;
      typed = true;
      held.set(evdev, to);
      options.keyTaken(evdev, true, time);
      waiting = null;
      waits?.(keys);
      for (const each of to) tell("Activated", each, time);
      return true;
    },
    portal(from) {
      bus = from;
      const opened = createPortalSessions(from);
      const unfollow = onShortcutProgramsChange(changed);
      const of = (path: DBusValue | undefined, by: string | undefined) => {
        const session = sessions.get(text(path));
        return session && session.by === by ? session : null;
      };
      const run = (
        handle: DBusValue | undefined,
        work: (closed: AbortSignal) => Promise<PortalAnswer>,
      ) => runRequest(from, handle, "shortcuts", work);
      return {
        interfaces: [
          {
            name: PORTAL,
            properties: { version: { signature: "u", read: () => 2 } },
            signals: {
              Activated: "osta{sv}",
              Deactivated: "osta{sv}",
              ShortcutsChanged: "oa(sa{sv})",
            },
            methods: {
              CreateSession: {
                in: "oosa{sv}",
                out: "ua{sv}",
                async call([, path, app], { sender }) {
                  const by = await fromPortal(from, sender);
                  const made = opened.open(text(path), text(app));
                  if (!made) return [FAILED, NOTHING];
                  const { ended } = made;
                  sessions.set(made.path, {
                    path: made.path,
                    by,
                    app: made.app,
                    ended,
                    ids: null,
                    own: [],
                    configuring: false,
                  });
                  ended.addEventListener("abort", () => {
                    sessions.delete(made.path);
                  });
                  return [DONE, NOTHING];
                },
              },
              BindShortcuts: {
                in: "ooa(sa{sv})sa{sv}",
                out: "ua{sv}",
                call([handle, path, shortcuts], { sender }) {
                  const session = of(path, sender);
                  const all = wanted(shortcuts);
                  // Once for a session, as the portal has it.
                  if (!session || session.ids || !all.length || all.length > MOST)
                    return [FAILED, NOTHING];
                  session.ids = new Set(all.map(({ id }) => id));
                  return run(handle, async (closed) => {
                    const known = new Set(allOf(session).map(({ id }) => id));
                    const fresh = all.filter(({ id }) => !known.has(id));
                    if (fresh.length) {
                      const given = await ask(session, fresh, closed);
                      if (!given) {
                        // Nobody was asked: it may once the screen is unlocked.
                        if (!options.mayAsk()) session.ids = null;
                        return [CANCELLED, NOTHING];
                      }
                      keep(session, given);
                    }
                    return answer(boundOf(session));
                  });
                },
              },
              ListShortcuts: {
                in: "oo",
                out: "ua{sv}",
                call([, path], { sender }) {
                  const session = of(path, sender);
                  if (!session) return [FAILED, NOTHING];
                  return [...answer(session.ids ? boundOf(session) : allOf(session))];
                },
              },
              ConfigureShortcuts: {
                in: "osa{sv}",
                out: "",
                call([path], { sender }) {
                  const session = of(path, sender);
                  if (!session?.ids || session.configuring) return undefined;
                  session.configuring = true;
                  ask(session, boundOf(session), session.ended)
                    .then((given) => {
                      if (!given) return;
                      keep(session, given);
                      if (!session.app) changed();
                    })
                    .catch((error: unknown) => {
                      console.warn("[portal] shortcuts:", String(error));
                    })
                    .finally(() => {
                      session.configuring = false;
                    });
                  return undefined;
                },
              },
            },
          },
        ],
        dispose() {
          unfollow();
          opened.dispose();
          bus = null;
        },
      };
    },
  };
}
