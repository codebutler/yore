// The desktop this program itself is, as the Remote Desktop service has it: a
// request is asked in a dialog here, and the services list shows the visits.
import { notifyServicesChanged, registerService } from "../../../system/apps.ts";
import { access, enabled } from "../../../system/remote-desktop/internal/config.ts";
import { askPeer } from "../../../system/yorenet/internal/peer-request.ts";
import { activeRemoteDesktopSessions, start, stopRemoteDesktopSession } from "./server.ts";

export function startOwnDesktop(): Promise<void> {
  registerService("remote-desktop", {
    label: "Remote Desktop",
    isActive: () => enabled.get() && activeRemoteDesktopSessions().length > 0,
    quit: () => {
      stopRemoteDesktopSession();
    },
  });
  return start({
    ask: (request) => askPeer(access, request),
    changed: notifyServicesChanged,
  });
}
