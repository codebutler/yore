// Whether the login screen is light or dark: as the desktop of whoever logged
// in last is. A session leaves the one word in its user's own file, as it does
// the list of keyboards (bluetooth-keyboards.ts).
import { userInfo } from "node:os";
import { join } from "node:path";
import { readOwnedFile, replaceFile } from "./owned-file.ts";

export type LoginLook = "light" | "dark";

const SHARED = "/var/lib/yore-looks";

/** Leaves it for the login screen; without the folder that is as before. */
export function leaveLoginLook(look: LoginLook, shared = SHARED): void {
  try {
    replaceFile(join(shared, String(userInfo().uid)), `${look}\n`, 0o644);
  } catch (error) {
    console.warn("[login] the login screen does not know how this desktop looks:", String(error));
  }
}

/** What the user with the number `uid` left; light for whatever is not that. */
export function readLoginLook(uid: number | null, shared = SHARED): LoginLook {
  if (uid === null) return "light";
  try {
    return readOwnedFile(join(shared, String(uid)), uid, 16).trim() === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}
