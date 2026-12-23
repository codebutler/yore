// The portal's ways to see the screen (`org.freedesktop.impl.portal.ScreenCast`
// and `.Screenshot`), and its plain question whether a program may do
// something (`.Access`).
import type {
  DBusConnection,
  DBusInterface,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { number, properties, text } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import { Variant, type DBusValue } from "../../../sdk/platform/native/linux/dbus/wire.ts";
import type { Capture } from "./capture.ts";
import {
  CANCELLED,
  DONE,
  FAILED,
  NOTHING,
  runRequest,
  type PortalAnswer,
} from "./portal-request.ts";

const SESSION = "org.freedesktop.impl.portal.Session";

const SCREENS = 1;
const WINDOWS = 2;
const POINTER_HIDDEN = 1;
const POINTER_DRAWN = 2;

export interface CapturePortalOptions {
  readonly capture: Pick<Capture, "picture" | "color" | "share">;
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

interface CastSession {
  readonly path: string;
  readonly ended: AbortController;
  types: number;
  pointer: number;
  started: boolean;
}

const uint = (value: number) => new Variant("u", value);

export function capturePortal(
  bus: DBusConnection,
  options: CapturePortalOptions,
): { readonly interfaces: readonly DBusInterface[]; dispose(): void } {
  const sessions = new Map<string, CastSession>();

  const run = (
    handle: DBusValue | undefined,
    work: (closed: AbortSignal) => Promise<PortalAnswer>,
  ) => runRequest(bus, handle, "the screen", work);

  function openSession(path: string): CastSession {
    const session: CastSession = {
      path,
      ended: new AbortController(),
      types: SCREENS,
      pointer: POINTER_HIDDEN,
      started: false,
    };
    const stop = bus.serve(path, [
      {
        name: SESSION,
        properties: { version: { signature: "u", read: () => 1 } },
        signals: { Closed: "" },
        methods: {
          Close: {
            in: "",
            out: "",
            call() {
              session.ended.abort();
              return undefined;
            },
          },
        },
      },
    ]);
    session.ended.signal.addEventListener("abort", () => {
      sessions.delete(path);
      stop();
    });
    sessions.set(path, session);
    return session;
  }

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
          call([, session]) {
            const path = text(session);
            if (sessions.has(path)) return [FAILED, NOTHING];
            openSession(path);
            return [DONE, new Map([["session_id", new Variant("s", path)]])];
          },
        },
        SelectSources: {
          in: "oosa{sv}",
          out: "ua{sv}",
          call([, path, , given]) {
            const session = sessions.get(text(path));
            if (!session || session.started) return [FAILED, NOTHING];
            const asked = properties(given);
            session.types = number(asked["types"]) & (SCREENS | WINDOWS) || SCREENS;
            session.pointer = number(asked["cursor_mode"]) || POINTER_HIDDEN;
            return [DONE, NOTHING];
          },
        },
        Start: {
          in: "oossa{sv}",
          out: "ua{sv}",
          call([handle, path, app]) {
            const session = sessions.get(text(path));
            if (!session || session.started) return [FAILED, NOTHING];
            session.started = true;
            return run(handle, async (closed) => {
              // Either ends it while the user is asked; after that only the
              // session does.
              const asking = AbortSignal.any([closed, session.ended.signal]);
              const share = await options.capture.share({
                app: options.nameOf(text(app)),
                screens: (session.types & SCREENS) !== 0,
                windows: (session.types & WINDOWS) !== 0,
                pointer: session.pointer === POINTER_DRAWN,
                signal: asking,
                ended() {
                  if (session.ended.signal.aborted) return;
                  bus.emit(session.path, SESSION, "Closed");
                  session.ended.abort();
                },
              });
              if (!share) return [CANCELLED, NOTHING];
              const { left, top, width, height } = share.area;
              const about = new Map([
                ["position", new Variant("(ii)", [Math.round(left), Math.round(top)])],
                ["size", new Variant("(ii)", [Math.round(width), Math.round(height)])],
                ["source_type", uint(share.kind === "screen" ? SCREENS : WINDOWS)],
              ]);
              return [
                DONE,
                new Map([
                  ["streams", new Variant("a(ua{sv})", [[share.node, about]])],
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
  return {
    interfaces,
    dispose() {
      for (const session of sessions.values()) session.ended.abort();
    },
  };
}
