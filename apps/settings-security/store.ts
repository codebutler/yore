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
  setPermission,
  type SavedPermission,
} from "../../sdk/system/scripting.ts";

import {
  portalPermissions,
  setPortalPermission,
  type PortalPermission,
} from "../../sdk/system/portal-permissions.ts";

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
  /** The portal keeps it, and not Yore. */
  readonly portal?: PortalPermission;
}

const PORTAL_DOING: Readonly<Record<PortalPermission["what"], string>> = {
  picture: "take pictures of the screen",
  camera: "use the camera",
};

/** What the computer's portal remembers of its own questions. */
export async function loadPortalDecisions(): Promise<ProgramDecision[]> {
  return (await portalPermissions()).map((portal) => ({
    key: `portal ${portal.what} ${portal.app}`,
    title: portal.name,
    path: portal.app,
    doing: PORTAL_DOING[portal.what],
    value: portal.value,
    portal,
  }));
}

/** Saves another answer where the first is kept; "ask" forgets it. */
export const setProgramDecision = (
  { key, portal }: ProgramDecision,
  value: SavedPermission | "ask",
): Promise<void> => (portal ? setPortalPermission(portal, value) : setPermission(key, value));

/** By program, then by what they do. */
export const inOrder = (programs: readonly ProgramDecision[]): ProgramDecision[] =>
  [...programs].sort(
    (a, b) =>
      a.title.localeCompare(b.title) ||
      a.path.localeCompare(b.path) ||
      a.doing.localeCompare(b.doing),
  );

/** Every decision Yore saved, split into app control and programs acting as the
 *  user. */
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
  return { apps, programs };
}
