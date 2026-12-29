// Asking a service for something polkit guards.
import { DBusError, type DBusCall, type DBusConnection } from "./connection.ts";

/** Whether `error` says no more than that the user did not allow it: closed
 *  the question, or has no administrator's password. */
export const isRefusal = (error: unknown): boolean =>
  error instanceof DBusError &&
  /\.(?:AccessDenied|InteractiveAuthorizationRequired|NotAuthorized|PermissionDenied)$/.test(
    error.code,
  );

/** Calls, waiting as long as the user is asked; false when they did not allow
 *  it. */
export async function callAllowed(bus: DBusConnection, call: DBusCall): Promise<boolean> {
  try {
    await bus.call({ ...call, timeout: 0, interactive: true });
    return true;
  } catch (error) {
    if (isRefusal(error)) return false;
    throw error;
  }
}
