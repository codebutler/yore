// Remote Desktop for the panel that sets it up: `yore-netd` serves it, and is
// told over the session bus.
import {
  connectDBus,
  sessionBusAddress,
  type DBusConnection,
} from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { linuxRemoteDesktop } from "../../../../sdk/platform/native/linux/remote-desktop-bus.ts";
import { errorText } from "../../../../sdk/std/errors.ts";
import { notify } from "../../../../sdk/system/notify.ts";
import type { RemoteDesktopAvailability } from "../../../../sdk/system/remote-desktop.ts";
import {
  access,
  enabled,
  maxViewers,
} from "../../../../sdk/system/remote-desktop/internal/config.ts";
import {
  setRemoteDesktopHostWorkerTransport,
  setRemoteDesktopWorkerTransport,
} from "../../../../sdk/system/remote-desktop/internal/transport.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";

const AVAILABILITY: ReadonlySet<string> = new Set<RemoteDesktopAvailability>([
  "ready",
  "offline",
  "desktop-unavailable",
]);

const bindRemoteDesktop: SingleAppBinding = () => {
  let bus: Promise<DBusConnection> | null = null;
  const service = linuxRemoteDesktop(() => (bus ??= connectDBus(sessionBusAddress())));
  const show = () => {
    const state = service.read();
    if (!state) return;
    enabled.set(state.enabled);
    maxViewers.set(state.maxViewers);
    access.state.set({ trusted: state.trusted, blocked: state.blocked });
  };
  const unhear = service.subscribe(show);
  /** The panel shows it as done; when it was not, as it is. */
  const change = (done: Promise<boolean>) => {
    void done
      .then((yes) => {
        if (yes) return;
        show();
        notify("It stays as it is while somebody uses this desktop from afar.", {
          title: "Remote Desktop",
        });
      })
      .catch((error: unknown) => {
        show();
        notify(errorText(error), { title: "Remote Desktop" });
      });
    return true;
  };
  const releases = [
    setRemoteDesktopWorkerTransport({
      availability() {
        const state = service.read();
        return state && AVAILABILITY.has(state.availability)
          ? (state.availability as RemoteDesktopAvailability)
          : "offline";
      },
      onAvailabilityChanged: (listener) => service.subscribe(listener),
      setEnabled(on) {
        enabled.set(on);
        return change(service.setEnabled(on));
      },
      setMaxViewers(count) {
        maxViewers.set(count);
        return change(service.setMaxViewers(count));
      },
      forgetPeer: (pubkey) => change(service.forget(pubkey)),
      // It has none of these (`canOffer("remote-desktop-extras")`).
      setClipboardSync: () => false,
      setAllowResize: () => false,
      setAudioEnabled: () => false,
      setAllowPointerLock: () => false,
    }),
    setRemoteDesktopHostWorkerTransport({
      activeSessions: () => service.read()?.sessions ?? [],
      createInvite: () => service.invite(),
      stopSession(sid) {
        service.stop(sid).catch((error: unknown) => {
          notify(errorText(error), { title: "Remote Desktop" });
        });
      },
    }),
  ];
  return () => {
    unhear();
    for (const release of releases) release();
    bus?.then(
      (made) => {
        made.close();
      },
      () => {},
    );
  };
};
export default bindRemoteDesktop;
