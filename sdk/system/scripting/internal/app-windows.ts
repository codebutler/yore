// Who may turn a desktop Window into the AppWindow a program holds: the
// AppWindow class (sdk/system/scripting/apps.ts), whose constructor is
// private, hands its maker over here when it loads. The desktop's
// obstacles (sdk/system/screen.ts) name the window each one is with it.

import type { Window } from "../../../gui/toolkit.ts";
import type { AppWindow } from "../apps.ts";

let maker: ((win: Window) => Promise<AppWindow | null>) | null = null;

export function provideAppWindows(make: (win: Window) => Promise<AppWindow | null>): void {
  maker = make;
}

/** The AppWindow of a desktop window an app owns, or null (a window of no
 *  app: a dialog's, the system's). */
export async function appWindowOf(win: Window): Promise<AppWindow | null> {
  if (!maker) await import("../apps.ts");
  const create = maker;
  if (!create) throw new Error("AppWindow factory did not initialize");
  return create(win);
}
