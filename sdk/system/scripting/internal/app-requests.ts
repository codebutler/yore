// What the shell asks of an app that runs in a process of its own: to act on
// a file from its right-click menu, and to make a new document only it can.
// These are the user's own clicks, so no script reaches them and nothing asks
// for leave.
import { remoteAppsHost } from "../../../platform/remote-apps.ts";
import { YoreError } from "../../../std/errors.ts";
import { safeJsonable } from "./safe-jsonable.ts";

export type AppRequest = "fileAction" | "create";

/** Asks app `id` in its own process, started for it without a window. */
async function ask(id: string, operation: AppRequest, args: readonly unknown[]): Promise<unknown> {
  const host = remoteAppsHost();
  if (host?.place(id) !== "elsewhere")
    throw new YoreError(`${id} cannot be asked to do this here`, "ENOTSUP");
  if (!(await host.running([id])).has(id)) await host.start(id, true);
  return (await host.call(id, { operation, args }, true)).value;
}

/** Runs app `id`'s file action on `entry`. */
export async function askFileAction(id: string, action: string, entry: unknown): Promise<void> {
  await ask(id, "fileAction", [action, safeJsonable(entry) ?? null]);
}

/** Has app `id` make its new `label` for `folder`; the path of what it made. */
export async function askCreate(
  id: string,
  label: string,
  folder: string,
  extras: Record<string, unknown>,
): Promise<string> {
  const path = await ask(id, "create", [label, folder, safeJsonable(extras) ?? {}]);
  if (typeof path !== "string") throw new YoreError(`${id} made no ${label}`, "EIO");
  return path;
}

export const isAppRequest = (operation: string): operation is AppRequest =>
  operation === "fileAction" || operation === "create";

/** The app's side. */
export async function answerAppRequest(
  id: string,
  operation: AppRequest,
  args: readonly unknown[],
): Promise<unknown> {
  const { APPS, loadAppModule } = await import("../../apps.ts");
  const [name, target, extras] = args;
  if (operation === "fileAction") {
    const app = await loadAppModule(id);
    if (typeof app.runFileAction !== "function" || typeof name !== "string")
      throw new YoreError(`${id} does not act on files`, "UNKNOWN_VERB");
    await app.runFileAction(name, { entry: target });
    return null;
  }
  const spec = APPS[id]?.creates?.find(({ label }) => label === name);
  if (!spec || typeof target !== "string")
    throw new YoreError(`${id} makes no ${String(name)}`, "UNKNOWN_VERB");
  const { createFile } = await import("../../files/internal/file-creator.ts");
  return createFile(spec, target, (extras ?? {}) as Record<string, unknown>);
}
