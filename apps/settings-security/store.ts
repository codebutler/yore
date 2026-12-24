// Security settings store — the script-permissions map read/mutation
// (issue #66; hoisted out of settings-sharing when the panel got its own
// app). The map lives on the identity record, which only the system may
// write, so the scripting service owns both halves.

import {
  ASKING_DOING,
  EMULATED_DOING,
  PROGRAM_ACTIONS,
  SCRIPT_RUN_DOING,
  decisionSubject,
  loadPermissions,
  type SavedPermission,
} from "../../sdk/system/scripting.ts";

export { setPermission, type SavedPermission as PermValue } from "../../sdk/system/scripting.ts";

/** A saved decision about an app scripts may control. */
export interface AppDecision {
  readonly key: string;
  readonly appId: string;
  readonly value: SavedPermission;
}

/** A saved decision about something a program may do as the user, or about a
 *  script or an emulated program running at all. */
export interface ProgramDecision {
  readonly key: string;
  /** The program's name. */
  readonly title: string;
  /** Its folder ("" when it has none). */
  readonly path: string;
  /** What it may do ("send mail as you"). */
  readonly doing: string;
  readonly value: SavedPermission;
  /** It is only kept that it may not: there is no Always. */
  readonly onlyNever?: true;
}

/** Every saved decision, split into app control and programs acting as the user
 *  (program rows sorted by program, then by what they do). */
export async function loadDecisions(): Promise<{
  apps: AppDecision[];
  programs: ProgramDecision[];
}> {
  const apps: AppDecision[] = [];
  const programs: ProgramDecision[] = [];
  for (const { appId: key, value } of await loadPermissions()) {
    const subject = decisionSubject(key);
    if (subject.kind === "app") apps.push({ key, appId: subject.appId, value });
    else if (subject.kind === "script")
      programs.push({ key, title: subject.name, path: "", doing: SCRIPT_RUN_DOING, value });
    else if (subject.kind === "emulated")
      programs.push({
        key,
        title: subject.name,
        path: "",
        doing: EMULATED_DOING[subject.access],
        value,
      });
    else if (subject.kind === "asking")
      programs.push({
        key,
        title: subject.name,
        path: subject.app,
        doing: ASKING_DOING,
        value,
        onlyNever: true,
      });
    else
      programs.push({
        key,
        title: subject.title,
        path: subject.path,
        doing: PROGRAM_ACTIONS[subject.action].doing,
        value,
      });
  }
  programs.sort(
    (a, b) =>
      a.title.localeCompare(b.title) ||
      a.path.localeCompare(b.path) ||
      a.doing.localeCompare(b.doing),
  );
  return { apps, programs };
}
