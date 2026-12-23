// Remote Desktop as `yore-netd` serves it: the network and who may come are
// here, with the service every platform has (sdk/net/remote-desktop); the
// desktop is another process, and gives its picture, takes the input and asks
// its user, over the line of desktop-line.ts. Off until the user switches it
// on, and the line is there only while it is.
import { bindCompressionHost } from "../../../sdk/platform/compression.ts";
import { bindDesktopCapture } from "../../../sdk/platform/desktop-capture.ts";
import { bindDesktopRemoteInput } from "../../../sdk/platform/desktop-remote-input.ts";
import { bindLifecycleHost } from "../../../sdk/platform/lifecycle.ts";
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { askDesktop } from "../../../sdk/platform/native/linux/desktop-bus.ts";
import {
  serveRemoteDesktop,
  type RemoteDesktopServiceState,
} from "../../../sdk/platform/native/linux/remote-desktop-bus.ts";
import { visitSocket } from "../../../sdk/platform/native/linux/visit-wire.ts";
import { compressedPngBytesFromRgba } from "../../../sdk/platform/pixels-png.ts";
import { streamCompressionHost } from "../../../sdk/platform/stream-compression.ts";
import type { PeerPolicy } from "../../../sdk/system/yorenet/internal/peer-policy.ts";
import type { PeerAnswer, PeerRequest } from "../../../sdk/system/yorenet/internal/peer-request.ts";
import { bindSeam } from "../seams.ts";
import { openDesktopLine, type DesktopLine } from "./desktop-line.ts";

/** How long until the desktop is looked for again: it starts after this, and
 *  may start again. */
const LOOK_MS = 3000;

/** Who is let in without a question, and who is asked about again although
 *  the user trusts them: they were sent away here. Only this process knows it,
 *  so it lasts until the next login. */
export function createAdmission(
  access: Pick<PeerPolicy, "decide" | "trust" | "block">,
  ask: (
    question: { grant: "view" | "control"; name: string; key: string },
    signal?: AbortSignal,
  ) => Promise<"once" | "always" | "deny" | "block" | null>,
) {
  const again = new Set<string>();
  return {
    /** The user took `grants` from them. */
    sentAway(pubkey: string, grants: readonly ("view" | "control")[]) {
      for (const grant of grants) again.add(`${grant} ${pubkey}`);
    },
    async ask(request: PeerRequest): Promise<PeerAnswer> {
      const { pubkey, name, grant, signal } = request;
      if (grant !== "view" && grant !== "control") return "deny";
      const decision = access.decide(pubkey, grant);
      if (decision === "blocked") return "block";
      if (decision === "trusted" && !again.has(`${grant} ${pubkey}`)) return "allow";
      const answer = await ask({ grant, name, key: pubkey }, signal);
      if (signal?.aborted) return null;
      if (answer === "always") {
        for (const each of request.trustGrants ?? [grant]) {
          access.trust(pubkey, name, each);
          again.delete(`${each} ${pubkey}`);
        }
        return "allow";
      }
      if (answer === "block") {
        access.block(pubkey, name);
        return "block";
      }
      return answer === "once" ? "allow" : "deny";
    },
  };
}

/** Serves the desktop of this session until released. The storage and the
 *  identity are bound before. */
export async function startRemoteDesktop(options: {
  /** `XDG_RUNTIME_DIR`. */
  readonly runtime: string;
  readonly bus: DBusConnection;
}): Promise<() => Promise<void>> {
  const { bus } = options;
  const releases: (() => void | Promise<void>)[] = [];
  const push = (release: () => void | Promise<void>) => releases.push(release);
  const nothing = () => {};

  // The computer's service: no page of it is ever hidden.
  push(
    bindSeam("bindLifecycleHost", () =>
      bindLifecycleHost({
        onUnhandledRejection: () => nothing,
        isPageHidden: () => false,
        onPageHide: () => nothing,
        onVisibilityChange: () => nothing,
      }),
    ),
  );
  push(bindSeam("bindCompressionHost", () => bindCompressionHost(streamCompressionHost)));

  let line: DesktopLine | null = null;
  const listeners = new Set<() => void>();
  const tell = () => {
    for (const listener of Array.from(listeners)) listener();
  };
  const listen = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const waiting = new Set<() => void>();
  push(
    bindSeam("bindDesktopCapture", () =>
      bindDesktopCapture({
        backend: "native-skia",
        available: () => line?.capture.available() ?? false,
        snapshot: (wanted) => line?.capture.snapshot(wanted) ?? Promise.resolve(null),
        onChanged: listen,
      }),
    ),
  );
  push(
    bindSeam("bindDesktopRemoteInput", () =>
      bindDesktopRemoteInput({
        pointer: (sample) => line?.input.pointer(sample) ?? false,
        wheel: (sample) => line?.input.wheel(sample) ?? false,
        key: (sample) => line?.input.key(sample),
        text: (value) => line?.input.text(value),
        preedit: (value, start, length) => line?.input.preedit(value, start, length),
        cancelComposition: () => line?.input.cancelComposition(),
        cancel: () => line?.input.cancel(),
      }),
    ),
  );

  // They read what was set as they are loaded.
  const server = await import("../../../sdk/net/remote-desktop/internal/server.ts");
  const config = await import("../../../sdk/system/remote-desktop/internal/config.ts");
  const { remoteDesktopAvailability } = await import("../../../sdk/system/remote-desktop.ts");
  const { access, enabled, maxViewers } = config;

  const admission = createAdmission(
    access,
    (question, signal) => line?.ask(question, signal) ?? Promise.resolve(null),
  );
  const sessions = () => server.activeRemoteDesktopSessions();
  const controlled = () => sessions().some(({ control }) => control);
  const sayWho = () => {
    line?.visitors(
      sessions().map(({ sid, name, pubkey, control }) => ({
        id: sid,
        name,
        key: pubkey,
        control,
      })),
    );
  };

  /** Ends the visit of session `sid`, or every one. Whoever is always let in
   *  is asked about the next time: they were sent away. */
  const sendAway = (sid?: string) => {
    for (const each of sessions())
      if (sid === undefined || each.sid === sid)
        admission.sentAway(each.pubkey, ["view", "control"]);
    server.stopRemoteDesktopSession(sid);
  };

  let looking: ReturnType<typeof setTimeout> | undefined;
  let opening = false;
  let over = false;
  const look = () => {
    clearTimeout(looking);
    looking = undefined;
    if (over || opening || line || !enabled.get()) return;
    opening = true;
    let made: DesktopLine | null = null;
    openDesktopLine({
      path: visitSocket(options.runtime),
      claim: (secret) => askDesktop(bus, "ClaimVisit", "s", [secret]),
      encodePng: ({ width, height, data }) => compressedPngBytesFromRgba(width, height, data),
      waiting() {
        for (const listener of Array.from(waiting)) listener();
      },
      stop(sid, what) {
        if (what === "visit") {
          sendAway(sid);
          return;
        }
        const session = sessions().find((each) => each.sid === sid);
        if (!session) return;
        admission.sentAway(session.pubkey, ["control"]);
        server.revokeRemoteDesktopControl(sid);
      },
      ended(taken) {
        const session = sessions().find(({ control }) => control);
        if (!session) return;
        if (taken) admission.sentAway(session.pubkey, ["control"]);
        server.revokeRemoteDesktopControl(session.sid);
      },
      closed() {
        if (line === made) line = null;
        tell();
        look();
      },
    })
      .then(
        (next) => {
          made = next;
          if (over || !enabled.get()) {
            next.close();
            return;
          }
          line = next;
          next.capture.onChanged(tell);
          sayWho();
          tell();
        },
        // No desktop of Yore's runs, or it does not run yet.
        () => {},
      )
      .finally(() => {
        opening = false;
        if (!line && !over && enabled.get()) looking = setTimeout(look, LOOK_MS);
      });
  };

  const read = (): RemoteDesktopServiceState => {
    const availability = remoteDesktopAvailability();
    return {
      enabled: enabled.get(),
      availability:
        availability === "capture-unavailable" ? "desktop-unavailable" : availability,
      maxViewers: maxViewers.get(),
      ...access.state.get(),
      sessions: sessions(),
    };
  };
  const served = serveRemoteDesktop(bus, {
    read,
    // Whoever uses the desktop from afar has its Settings too.
    setEnabled: (on) => (on && controlled() ? false : config.setEnabled(on)),
    setMaxViewers: (count) => !controlled() && config.setMaxViewers(count),
    forget: (pubkey) => !controlled() && access.forget(pubkey),
    invite: () =>
      controlled()
        ? Promise.reject(new Error("Somebody uses this desktop from afar now"))
        : server.createRemoteDesktopInvite(),
    stop: sendAway,
  });
  push(served.stop);
  // Who asked before it was served has no answer.
  served.changed();

  await server.start({
    ask: (request) => admission.ask(request),
    changed() {
      sayWho();
      served.changed();
    },
    features: new Set(["private"]),
    waiting: {
      get: () => line?.waits() ?? null,
      onChanged(listener) {
        waiting.add(listener);
        return () => waiting.delete(listener);
      },
      dismiss: (question) => line?.dismiss(question) ?? Promise.resolve(false),
    },
  });
  push(() => {
    server.stop();
  });

  let said = "";
  /** The picture changes many times a second; what Settings shows, seldom. */
  const news = () => {
    const now = JSON.stringify(read());
    if (now === said) return;
    said = now;
    served.changed();
  };
  const { networkState } = await import("../../../sdk/system/yorenet.ts");
  let available: boolean | undefined;
  push(
    listen(() => {
      const now = line?.capture.available() ?? false;
      if (now === available) return;
      available = now;
      news();
    }),
  );
  for (const each of [
    maxViewers.on(news),
    access.state.on(news),
    networkState.on(news),
    enabled.on(() => {
      if (enabled.get()) look();
      else {
        // The sessions end first; then nobody here has the desktop.
        const last = line;
        line = null;
        last?.close();
      }
      news();
    }),
  ])
    push(() => {
      each();
    });

  return async () => {
    over = true;
    clearTimeout(looking);
    for (const release of releases.reverse()) await release();
    line?.close();
    line = null;
  };
}
