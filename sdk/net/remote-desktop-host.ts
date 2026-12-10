/** Attended Remote Desktop hosting over YoreNet. */
export {
  activeRemoteDesktopSession,
  activeRemoteDesktopSessions,
  createRemoteDesktopInvite,
  revokeRemoteDesktopControl,
  start,
  stop,
  stopRemoteDesktopSession,
  type ActiveRemoteDesktopSession,
} from "./remote-desktop/internal/server.ts";
