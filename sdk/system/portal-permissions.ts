// The user's answers to the portal's own questions about other programs, for the
// panel that lists them. Empty where the computer has no portal.
import {
  portalPermissionsHost,
  type PortalPermission,
  type PortalPermissionsHost,
} from "../platform/portal-permissions.ts";

export type { PortalPermission } from "../platform/portal-permissions.ts";

export const portalPermissions = (): Promise<PortalPermission[]> =>
  portalPermissionsHost()?.list() ?? Promise.resolve([]);

export const setPortalPermission: PortalPermissionsHost["set"] = (of, value) =>
  portalPermissionsHost()?.set(of, value) ?? Promise.resolve();
