// Which tray icons each program put there. A program's icon ids are named
// under its app (sdk/system/tray.ts), but several programs can share an app —
// every run in the Wrench IDE is the "wrench" app's — so the app's record
// cannot say whether THIS program has an icon showing (a made app's close
// box closes to the tray only while it does).

import type { Program } from "../../program/internal/program.ts";
import { iconById, type TrayIcon } from "./model.ts";

/** Each program's icons by tray id, as the icon it put there: two programs
 *  of one app may use the same id, and only the one whose icon is in the
 *  tray now has it. */
const owned = new WeakMap<Program, Map<string, TrayIcon>>();

/** `program` put `icon` in the tray as `trayId`. */
export function noteProgramIcon(program: Program, trayId: string, icon: TrayIcon): void {
  let ids = owned.get(program);
  if (!ids) {
    ids = new Map<string, TrayIcon>();
    owned.set(program, ids);
  }
  ids.set(trayId, icon);
}

/** `program`'s icon `trayId` left the tray. */
export function dropProgramIcon(program: Program, trayId: string): void {
  owned.get(program)?.delete(trayId);
}

/** How many of `program`'s icons are in the tray now. */
export function programTrayIconCount(program: Program): number {
  let count = 0;
  for (const [id, icon] of owned.get(program) ?? []) if (iconById(id) === icon) count++;
  return count;
}
