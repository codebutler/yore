// The full desktop's background services. Restricted hosts choose a separate
// set without importing the implementations of unavailable capabilities.
import type { DesktopBackgroundServices } from "./desktop/index.ts";

export const DESKTOP_BACKGROUND_SERVICES: DesktopBackgroundServices = [
  ["net-fs", () => import("../sdk/system/neighbors/internal/bootstrap.ts")],
  ["net-web", () => import("../sdk/system/web/internal/bootstrap.ts")],
  ["shell-server", () => import("../sdk/system/shell-server/internal/bootstrap.ts")],
  ["remote-desktop", () => import("../sdk/net/remote-desktop-host.ts")],
  ["sharing-indicator", () => import("./tray/sharing.ts")],
  ["folder-sync", () => import("../sdk/system/sync/internal/bootstrap.ts")],
];
