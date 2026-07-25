// js/shell-server/ — remote access to the pc ash shell over vnet (telnet)
// and later P2P / SSH. Hoisted service (like js/net-web/), not an app.

export {
  start,
  getStatus,
  setServingEnabled,
  getServingEnabledSync,
  listSessions,
  kickAll,
  kickSession,
} from "./bootstrap.ts";
export { TELNET_PORT } from "./telnet.ts";
export type { SessionInfo, ShellSession, ByteSurface } from "./types.ts";
