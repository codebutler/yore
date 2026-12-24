// What keeps the versions of the user's files on a computer of their own
// (real-file-versions.ts): one store in Yore's data folder, which every Yore
// program opens, in a folder and a file only this user can read.

import { foreignVolumes } from "../../sdk/platform/native/foreign-volumes.ts";
import { realFileClones } from "../../sdk/platform/native/real-file-clones.ts";
import { bunFileSpace, bunFileUnlock } from "../../sdk/platform/native/real-file-space.ts";
import { bunSqliteFileHost } from "../../sdk/system/files/internal/backends/bun-sqlite-host.ts";
import { createSqliteVersionStore } from "../../sdk/system/files/internal/backends/sqlite-versions.ts";
import { createRealFileVersions } from "../../sdk/system/files/internal/real-file-history.ts";
import type { RealFileVersions } from "../../sdk/system/files/internal/real-file-versions.ts";
import { identityParticipants } from "../../sdk/system/files/internal/session-participants.ts";

/** `source`: the app whose program this is. */
export function createUserFileVersions(dataRoot: string, source?: string): RealFileVersions {
  const folder = `${dataRoot}/History`;
  const clones = realFileClones(`${folder}/clones`, {
    space: bunFileSpace(),
    unlock: bunFileUnlock(),
  });
  return createRealFileVersions({
    store: createSqliteVersionStore(`${folder}/versions.sqlite3`, bunSqliteFileHost, clones),
    clones,
    ...(source === undefined ? {} : { source }),
    participants: identityParticipants,
    foreign: foreignVolumes(folder),
    tell(message) {
      import("../../sdk/system/notify.ts")
        .then(({ notify }) => {
          notify(message, { title: "Version History" });
        })
        .catch((error: unknown) => {
          console.warn("[file-history]", message, error);
        });
    },
  });
}
