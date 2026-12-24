// The portal's ways to see the screen (`org.freedesktop.impl.portal.ScreenCast`
// and `.Screenshot`), and its plain question whether a program may do
// something (`.Access`).
import type {
  DBusConnection,
  DBusInterface,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { number, properties, text } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import { Variant, type DBusValue } from "../../../sdk/platform/native/linux/dbus/wire.ts";
import type { AskedToAllow } from "../../../sdk/system/dialog/internal/ask-to-allow.ts";
import type { Capture, Share } from "./capture.ts";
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
import type { AskingProgram, ProgramQuestions } from "./program-questions.ts";

const SCREENS = 1;
const WINDOWS = 2;
const POINTER_HIDDEN = 1;
const POINTER_DRAWN = 2;

export interface CapturePortalOptions {
  readonly capture: Pick<Capture, "picture" | "color" | "share">;
  readonly sessions: PortalSessions;
  readonly questions: ProgramQuestions;
  /** What the user knows program `app` as. */
  nameOf(app: string): string;
  confirm(asked: AskedToAllow & { readonly signal: AbortSignal }): Promise<boolean>;
}

/** What a program would like to see in a session. */
interface Wanted {
  readonly types: number;
  readonly pointer: number;
}

/** The part of a session that shows something of the screen. */
export interface PortalCast {
  /** Whether the program asked to see anything. */
  wants(session: PortalSession): boolean;
  /** Asks what it may see and shares that; null when nothing. */
  start(
    session: PortalSession,
    options: {
      /** The program, as the user knows it. */
      readonly name: string;
      /** Takes the question away. */
      readonly closed: AbortSignal;
      /** What was shared the last time: shared again unasked, if it is there. */
      readonly again?: string;
    },
  ): Promise<{ readonly share: Share; readonly streams: Variant } | null>;
}

const uint = (value: number) => new Variant("u", value);

export function capturePortal(
  bus: DBusConnection,
  options: CapturePortalOptions,
): { readonly interfaces: readonly DBusInterface[]; readonly cast: PortalCast } {
  const { sessions } = options;
  const programOf = (app: string): AskingProgram => ({ app, name: options.nameOf(app) });
  const wanted = new WeakMap<PortalSession, Wanted>();
  const started = new WeakSet<PortalSession>();

  /** One thing the portal asks for a program. */
  const run = (
    sender: string | undefined,
    handle: DBusValue | undefined,
    work: (closed: AbortSignal) => Promise<PortalAnswer>,
    how?: { readonly isKept: boolean },
  ) =>
    // (It can be closed from the start.)
    runRequest(
      bus,
      handle,
      "the screen",
      async (closed) => {
        await fromPortal(bus, sender);
        return closed.aborted ? [CANCELLED, NOTHING] : work(closed);
      },
      how,
    );

  const cast: PortalCast = {
    wants: (session) => wanted.has(session),
    async start(session, { name, closed, again }) {
      const { types, pointer } = wanted.get(session) ?? {
        types: SCREENS,
        pointer: POINTER_HIDDEN,
      };
      const share = await options.capture.share({
        program: { app: session.app, name },
        screens: (types & SCREENS) !== 0,
        windows: (types & WINDOWS) !== 0,
        pointer: pointer === POINTER_DRAWN,
        ...(again ? { again } : {}),
        // Either ends it while the user is asked; after that only the session
        // does.
        signal: AbortSignal.any([closed, session.ended]),
        ended() {
          session.close();
        },
      });
      if (!share) return null;
      const { left, top, width, height } = share.area;
      const about = new Map([
        ["position", new Variant("(ii)", [Math.round(left), Math.round(top)])],
        ["size", new Variant("(ii)", [Math.round(width), Math.round(height)])],
        ["source_type", uint(share.kind === "screen" ? SCREENS : WINDOWS)],
      ]);
      return { share, streams: new Variant("a(ua{sv})", [[share.node, about]]) };
    },
  };

  const interfaces: readonly DBusInterface[] = [
    {
      name: "org.freedesktop.impl.portal.ScreenCast",
      properties: {
        AvailableSourceTypes: { signature: "u", read: () => SCREENS | WINDOWS },
        AvailableCursorModes: { signature: "u", read: () => POINTER_HIDDEN | POINTER_DRAWN },
        version: { signature: "u", read: () => 5 },
      },
      methods: {
        CreateSession: {
          in: "oosa{sv}",
          out: "ua{sv}",
          async call([, path, app], { sender }) {
            await fromPortal(bus, sender);
            if (!sessions.open(text(path), text(app))) return [FAILED, NOTHING];
            return [DONE, new Map([["session_id", new Variant("s", text(path))]])];
          },
        },
        SelectSources: {
          in: "oosa{sv}",
          out: "ua{sv}",
          async call([, path, , given], { sender }) {
            await fromPortal(bus, sender);
            const session = sessions.get(text(path));
            if (!session || started.has(session)) return [FAILED, NOTHING];
            const asked = properties(given);
            wanted.set(session, {
              types: number(asked["types"]) & (SCREENS | WINDOWS) || SCREENS,
              pointer: number(asked["cursor_mode"]) || POINTER_HIDDEN,
            });
            return [DONE, NOTHING];
          },
        },
        Start: {
          in: "oossa{sv}",
          out: "ua{sv}",
          call([handle, path], { sender }) {
            return run(sender, handle, async (closed) => {
              const session = sessions.get(text(path));
              if (!session || started.has(session)) return [FAILED, NOTHING];
              started.add(session);
              const shown = await cast.start(session, {
                name: options.nameOf(session.app),
                closed,
              });
              if (!shown) return [CANCELLED, NOTHING];
              return [
                DONE,
                new Map([
                  ["streams", shown.streams],
                  // Asked again each time.
                  ["persist_mode", uint(0)],
                ]),
              ];
            });
          },
        },
      },
    },
    {
      name: "org.freedesktop.impl.portal.Screenshot",
      properties: { version: { signature: "u", read: () => 2 } },
      methods: {
        Screenshot: {
          in: "ossa{sv}",
          out: "ua{sv}",
          call: ([handle, app, , given], { sender }) =>
            run(sender, handle, async (signal) => {
              const path = await options.capture.picture({
                signal,
                choose: properties(given)["interactive"] === true,
                program: programOf(text(app)),
              });
              if (path === null) return [CANCELLED, NOTHING];
              const uri = `file://${path.split("/").map(encodeURIComponent).join("/")}`;
              return [DONE, new Map([["uri", new Variant("s", uri)]])];
            }),
        },
        PickColor: {
          in: "ossa{sv}",
          out: "ua{sv}",
          call: ([handle, app], { sender }) =>
            run(sender, handle, async (signal) => {
              const color = await options.capture.color({ program: programOf(text(app)), signal });
              return color
                ? [DONE, new Map([["color", new Variant("(ddd)", [...color])]])]
                : [CANCELLED, NOTHING];
            }),
        },
      },
    },
    {
      name: "org.freedesktop.impl.portal.Access",
      methods: {
        AccessDialog: {
          in: "osssssa{sv}",
          out: "ua{sv}",
          call: ([handle, app, , title, subtitle, body, given], { sender }) =>
            run(
              sender,
              handle,
              async (signal) => {
                const asked = properties(given);
                const label = (name: string, otherwise: string) =>
                  text(asked[name]).replaceAll(/_(.)/g, "$1") || otherwise;
                // A visitor may take it away, and the portal is to keep nothing of that.
                const away = new AbortController();
                const over = AbortSignal.any([signal, away.signal]);
                // (Not offered here not to be asked again: the portal keeps a no.)
                const yes = await options.questions.ask(programOf(text(app)), over, () =>
                  options.confirm({
                    title: text(title),
                    body: [text(subtitle), text(body)].filter(Boolean).join("\n\n"),
                    agree: label("grant_label", "Allow"),
                    refuse: label("deny_label", "Don't Allow"),
                    signal: over,
                    takenAway() {
                      away.abort();
                    },
                  }),
                );
                if (away.signal.aborted)
                  throw refused("It was taken away before the user answered");
                if (yes === null) throw refused("The user is not asked now");
                return [yes ? DONE : CANCELLED, NOTHING];
              },
              { isKept: true },
            ),
        },
      },
    },
  ];
  return { interfaces, cast };
}
