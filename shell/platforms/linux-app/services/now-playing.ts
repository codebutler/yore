// The app's player as other programs know one (MPRIS,
// `org.mpris.MediaPlayer2.*`): the desktop's play keys, playerctl, KDE
// Connect.
import {
  connectDBus,
  sessionBusAddress,
  type DBusConnection,
  type DBusInterface,
} from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { number } from "../../../../sdk/platform/native/linux/dbus/objects.ts";
import { Variant, type DBusValue } from "../../../../sdk/platform/native/linux/dbus/wire.ts";
import {
  bindNowPlayingHost,
  type NowPlaying,
  type OfferedPlayer,
  type PlayerControls,
} from "../../../../sdk/platform/now-playing.ts";
import { openApp, quitApp } from "../../../../sdk/system/apps.ts";
import { bindSeam } from "../../seams.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";

const PATH = "/org/mpris/MediaPlayer2";
const ROOT = "org.mpris.MediaPlayer2";
const PLAYER = "org.mpris.MediaPlayer2.Player";
const TRACK = "/computer/yore/track";
const MICROSECONDS = 1_000_000;

export interface PlayerApp {
  readonly id: string;
  readonly label: string;
  raise(): void;
  quit(): void;
}

/** Serves `controls` as `app`'s player on `bus`, which it does not close. */
export function servePlayer(
  bus: Pick<DBusConnection, "serve" | "own" | "disown" | "emit">,
  app: PlayerApp,
  controls: PlayerControls,
  first: NowPlaying,
  pid: number,
): OfferedPlayer {
  let now = first;
  /** Tells one piece from the next. */
  let track = 1;
  const micro = (seconds: number) => BigInt(Math.round(Math.max(0, seconds) * MICROSECONDS));
  const position = () => micro(controls.position());
  const trackPath = () => `${TRACK}/${String(track)}`;

  const metadata = () => {
    const about = new Map<string, Variant>([
      ["mpris:trackid", new Variant("o", trackPath())],
      ["xesam:title", new Variant("s", now.title)],
    ]);
    if (now.artist) about.set("xesam:artist", new Variant("as", [now.artist]));
    if (now.duration > 0) about.set("mpris:length", new Variant("x", micro(now.duration)));
    return about;
  };
  const status = () => ({ playing: "Playing", paused: "Paused", stopped: "Stopped" })[now.state];

  const seek = (seconds: number) => {
    controls.seek(seconds);
    bus.emit(PATH, PLAYER, "Seeked", { signature: "x", body: [position()] });
  };
  const does = (run: () => void) => ({
    in: "",
    out: "",
    call() {
      run();
      return undefined;
    },
  });
  const always = (signature: string, value: DBusValue) => ({ signature, read: () => value });

  const interfaces: readonly DBusInterface[] = [
    {
      name: ROOT,
      properties: {
        Identity: always("s", app.label),
        DesktopEntry: always("s", `computer.yore.${app.id}`),
        CanRaise: always("b", true),
        CanQuit: always("b", true),
        HasTrackList: always("b", false),
        SupportedUriSchemes: always("as", []),
        SupportedMimeTypes: always("as", []),
      },
      methods: {
        Raise: does(() => {
          app.raise();
        }),
        Quit: does(() => {
          app.quit();
        }),
      },
    },
    {
      name: PLAYER,
      properties: {
        PlaybackStatus: { signature: "s", read: status },
        Metadata: { signature: "a{sv}", read: metadata },
        Position: { signature: "x", read: position },
        Rate: always("d", 1),
        MinimumRate: always("d", 1),
        MaximumRate: always("d", 1),
        Volume: always("d", 1),
        CanGoNext: always("b", true),
        CanGoPrevious: always("b", true),
        CanPlay: always("b", true),
        CanPause: always("b", true),
        CanSeek: always("b", true),
        CanControl: always("b", true),
      },
      signals: { Seeked: "x" },
      methods: {
        Play: does(() => {
          controls.play();
        }),
        Pause: does(() => {
          controls.pause();
        }),
        PlayPause: does(() => {
          if (now.state === "playing") controls.pause();
          else controls.play();
        }),
        Stop: does(() => {
          controls.stop();
        }),
        Next: does(() => {
          controls.next();
        }),
        Previous: does(() => {
          controls.previous();
        }),
        Seek: {
          in: "x",
          out: "",
          call([by]) {
            const to = controls.position() + number(by) / MICROSECONDS;
            // Past its end is the next one.
            if (now.duration > 0 && to >= now.duration) controls.next();
            else seek(Math.max(0, to));
            return undefined;
          },
        },
        SetPosition: {
          in: "ox",
          out: "",
          call([of, to]) {
            const seconds = number(to) / MICROSECONDS;
            // Asked while another piece came on: it is not meant.
            if (of === trackPath() && seconds >= 0 && seconds <= now.duration) seek(seconds);
            return undefined;
          },
        },
        // It says it opens none (SupportedUriSchemes).
        OpenUri: { in: "s", out: "", call: () => undefined },
      },
    },
  ];

  const stop = bus.serve(PATH, interfaces);
  const plain = `${ROOT}.yore.${app.id.replaceAll(/[^A-Za-z0-9_]/g, "_")}`;
  const life = { name: "", over: false };
  const named = async () => {
    for (const each of [plain, `${plain}.instance${String(pid)}`]) {
      if (!(await bus.own(each))) continue;
      if (life.over) bus.disown(each);
      else life.name = each;
      return;
    }
  };
  named().catch((error: unknown) => {
    console.warn("[now-playing] nobody can steer this player:", String(error));
  });

  return {
    update(next) {
      const other = next.title !== now.title || next.artist !== now.artist;
      if (other) track++;
      now = next;
      bus.emit(PATH, "org.freedesktop.DBus.Properties", "PropertiesChanged", {
        signature: "sa{sv}as",
        body: [
          PLAYER,
          new Map([
            ["PlaybackStatus", new Variant("s", status())],
            ["Metadata", new Variant("a{sv}", metadata())],
          ]),
          [],
        ],
      });
      bus.emit(PATH, PLAYER, "Seeked", { signature: "x", body: [position()] });
    },
    dispose() {
      life.over = true;
      stop();
      if (life.name) bus.disown(life.name);
    },
  };
}

const bindNowPlaying: SingleAppBinding = ({ app: { id, manifest } }) =>
  bindSeam("bindNowPlayingHost", () =>
    bindNowPlayingHost({
      offer(controls) {
        const app: PlayerApp = {
          id,
          label: manifest.label,
          raise: () => void openApp(id),
          quit: () => void quitApp(id),
        };
        let latest: NowPlaying | null = null;
        let served: OfferedPlayer | null = null;
        let bus: DBusConnection | null = null;
        let over = false;
        connectDBus(sessionBusAddress()).then(
          (made) => {
            if (over) {
              made.close();
              return;
            }
            bus = made;
            if (latest) served = servePlayer(made, app, controls, latest, process.pid);
          },
          (error: unknown) => {
            console.warn("[now-playing] no session bus:", String(error));
          },
        );
        return {
          update(now) {
            latest = now;
            if (served) served.update(now);
            else if (bus) served = servePlayer(bus, app, controls, now, process.pid);
          },
          dispose() {
            over = true;
            served?.dispose();
            bus?.close();
          },
        };
      },
    }),
  );
export default bindNowPlaying;
