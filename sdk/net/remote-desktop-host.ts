/** Attended Remote Desktop hosting over YoreNet. */
import {
  activeRemoteDesktopSession as localActiveSession,
  activeRemoteDesktopSessions as localActiveSessions,
  createRemoteDesktopInvite as localCreateInvite,
  revokeRemoteDesktopControl,
  start,
  stop,
  stopRemoteDesktopSession as localStopSession,
  type ActiveRemoteDesktopSession,
} from "./remote-desktop/internal/server.ts";
import { remoteDesktopHostWorkerTransport } from "../system/remote-desktop/internal/transport.ts";

export { revokeRemoteDesktopControl, start, stop, type ActiveRemoteDesktopSession };

export function activeRemoteDesktopSession(): ReturnType<typeof localActiveSession> {
  const remote = remoteDesktopHostWorkerTransport();
  if (remote) return remote.activeSessions()[0] ?? null;
  return localActiveSession();
}

export function activeRemoteDesktopSessions(): readonly ActiveRemoteDesktopSession[] {
  const remote = remoteDesktopHostWorkerTransport();
  if (remote) return remote.activeSessions();
  return localActiveSessions();
}

export function createRemoteDesktopInvite(): Promise<string> {
  const remote = remoteDesktopHostWorkerTransport();
  if (remote) return remote.createInvite();
  return localCreateInvite();
}

export function stopRemoteDesktopSession(sid?: string): void {
  const remote = remoteDesktopHostWorkerTransport();
  if (remote) {
    remote.stopSession(sid);
    return;
  }
  localStopSession(sid);
}
