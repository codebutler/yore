// Scripts that ask this program's app something from another one's process.
import {
  connectDBus,
  sessionBusAddress,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import {
  serveScripting,
  shareScriptEvents,
} from "../../../sdk/platform/native/linux/scripting-bus.ts";
import { appWindows, maybeQuit } from "../../../sdk/system/apps.ts";
import { shareEvents } from "../../../sdk/system/scripting/internal/app-events.ts";
import { answerCall } from "../../../sdk/system/scripting/internal/dispatcher.ts";
import {
  _uninstallScriptingBridges,
  installScriptingBridges,
} from "../../../sdk/system/scripting/internal/system-events.ts";

/** How long an app with nothing to show waits for the next question. What a
 *  script set in it is gone after that. */
const IDLE_MS = 5 * 60_000;

export async function answerScripts(app: {
  /** Its id here, and what other programs know it by. */
  readonly id: string;
  readonly program: string;
}): Promise<() => void> {
  let asked = 0;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const rest = () => {
    clearTimeout(idle);
    if (asked || appWindows(app.id).length) return;
    idle = setTimeout(() => {
      // One with a tray icon or a service stays.
      if (!asked) maybeQuit(app.id);
    }, IDLE_MS);
    idle.unref();
  };
  try {
    const bus = await connectDBus(sessionBusAddress());
    const stop = await serveScripting(bus, app.program, {
      async answer(call) {
        asked++;
        try {
          return await answerCall(app.id, call);
        } finally {
          asked--;
          rest();
        }
      },
    });
    const events = shareEvents(app.id, (event) => {
      outside.tell(event);
    });
    const outside = shareScriptEvents(bus, {
      heard: (event) => {
        events.deliver(event);
      },
    });
    installScriptingBridges({ files: false });
    rest();
    return () => {
      clearTimeout(idle);
      _uninstallScriptingBridges();
      events.stop();
      outside.stop();
      stop();
      bus.close();
    };
  } catch (error) {
    // It works without: only scripts cannot reach it.
    console.warn(`[scripting] ${app.program} takes no calls:`, String(error));
    return () => {
      clearTimeout(idle);
    };
  }
}
