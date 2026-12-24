// The Sharing tray icon of the desktop that serves its neighbors itself.
import {
  activeRemoteDesktopSessions,
  revokeRemoteDesktopControl,
  stopRemoteDesktopSession,
} from "../../sdk/net/remote-desktop-host.ts";
import { TOPIC_SERVICES_CHANGED } from "../../sdk/system/apps/internal/app-runtime-events.ts";
import { on } from "../../sdk/system/bus.ts";
import {
  TOPIC_SHELL_SESSIONS,
  kickSession,
  listSessions,
} from "../../sdk/system/shell-server/internal/sessions.ts";
import { showSharingIcon } from "./sharing-icon.ts";

let hide: (() => void) | null = null;

export function start(): Promise<void> {
  hide ??= showSharingIcon({
    desktops: activeRemoteDesktopSessions,
    shells: listSessions,
    stopDesktop: stopRemoteDesktopSession,
    revokeControl: revokeRemoteDesktopControl,
    endShell: kickSession,
    onChange(listener) {
      const offs = [on(TOPIC_SERVICES_CHANGED, listener), on(TOPIC_SHELL_SESSIONS, listener)];
      return () => {
        for (const off of offs) off();
      };
    },
  });
  return Promise.resolve();
}

export function stop(): void {
  hide?.();
  hide = null;
}
