// js/shell-server/ — remote access to the pc ash shell over vnet (telnet),
// P2P (Trystero), and later SSH. Hoisted service (like js/net-web/), not an app.

export {
  start,
  getStatus,
  setServingEnabled,
  getServingEnabledSync,
  listSessions,
  kickAll,
  kickSession,
  openRemoteSession,
  listRemoteShells,
} from "./bootstrap.ts";
export { TELNET_PORT } from "./telnet.ts";
export { SSH_PORT, setSshPassword } from "./ssh.ts";
export type { SessionInfo, ShellSession, ByteSurface } from "./types.ts";
