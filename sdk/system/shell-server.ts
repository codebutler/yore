// sdk/system/shell-server/internal/ — remote access to the pc ash shell over vnet (telnet),
// P2P (Trystero), and later SSH. Hoisted service (like sdk/system/web/internal/), not an app.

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
} from "./shell-server/internal/bootstrap.ts";
export { TELNET_PORT } from "./shell-server/internal/telnet.ts";
export { SSH_PORT, setSshPassword } from "./shell-server/internal/ssh.ts";
export type { SessionInfo, ShellSession, ByteSurface } from "./shell-server/internal/types.ts";
