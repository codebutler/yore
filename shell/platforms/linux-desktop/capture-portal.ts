// The portal's ways to see the screen (`org.freedesktop.impl.portal.ScreenCast`
// and `.Screenshot`), and its plain question whether a program may do
// something (`.Access`).
import type {
  DBusConnection,
  DBusInterface,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { number, properties, text } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import { Variant, type DBusValue } from "../../../sdk/platform/native/linux/dbus/wire.ts";
import type { Capture, Share } from "./capture.ts";
import {
  CANCELLED,
  DONE,
  FAILED,
  NOTHING,
  runRequest,
  type PortalAnswer,
} from "./portal-request.ts";
import type { PortalSession, PortalSessions } from "./portal-session.ts";

const SCREENS = 1;
const WINDOWS = 2;
const POINTER_HIDDEN = 1;
const POINTER_DRAWN = 2;

export interface CapturePortalOptions {
  readonly capture: Pick<Capture, "picture" | "color" | "share">;
  readonly sessions: PortalSessions;
  /** What the user knows program `app` as. */
  nameOf(app: string): string;
  confirm(options: {
    readonly title: string;
    readonly message: string;
    readonly okLabel: string;
    readonly cancelLabel: string;
    /** Takes the question away; it is then never answered. */
    readonly signal: AbortSignal;
  }): Promise<boolean>;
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
  const wanted = new WeakMap<PortalSession, Wanted>();
  const started = new WeakSet<PortalSession>();

  const run = (
    handle: DBusValue | undefined,
    work: (closed: AbortSignal) => Promise<PortalAnswer>,
  ) => runRequest(bus, handle, "the screen", work);

  const cast: PortalCast = {
    wants: (session) => wanted.has(session),
    async start(session, { name, closed, again }) {
      const { types, pointer } = wanted.get(session) ?? {
        types: SCREENS,
        pointer: POINTER_HIDDEN,
      };
      const share = await options.capture.share({
        app: name,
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
          call([, path, app]) {
            if (!sessions.open(text(path), text(app))) return [FAILED, NOTHING];
            return [DONE, new Map([["session_id", new Variant("s", text(path))]])];
          },
        },
        SelectSources: {
          in: "oosa{sv}",
          out: "ua{sv}",
          call([, path, , given]) {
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
          call([handle, path, app]) {
            const session = sessions.get(text(path));
            if (!session || started.has(session)) return [FAILED, NOTHING];
            started.add(session);
            return run(handle, async (closed) => {
              const shown = await cast.start(session, { name: options.nameOf(text(app)), closed });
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
          call: ([handle, app, , given]) =>
            run(handle, async (signal) => {
              const path = await options.capture.picture({
                signal,
                choose: properties(given)["interactive"] === true,
                app: options.nameOf(text(app)),
              });
              if (path === null) return [CANCELLED, NOTHING];
              const uri = `file://${path.split("/").map(encodeURIComponent).join("/")}`;
              return [DONE, new Map([["uri", new Variant("s", uri)]])];
            }),
        },
        PickColor: {
          in: "ossa{sv}",
          out: "ua{sv}",
          call: ([handle]) =>
            run(handle, async (signal) => {
              const color = await options.capture.color({ signal });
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
          call: ([handle, , , title, subtitle, body, given]) =>
            run(handle, async (signal) => {
              const asked = properties(given);
              const label = (name: string, otherwise: string) =>
                text(asked[name]).replaceAll(/_(.)/g, "$1") || otherwise;
              const yes = await options.confirm({
                title: text(title),
                message: [text(subtitle), text(body)].filter(Boolean).join("\n\n"),
                okLabel: label("grant_label", "Allow"),
                cancelLabel: label("deny_label", "Don't Allow"),
                signal,
              });
              return [yes ? DONE : CANCELLED, NOTHING];
            }),
        },
      },
    },
  ];
  return { interfaces, cast };
}
