// The versions of the user's files (Version History, Revert to, the History
// panel's Saved part): one store in the user's data folder, which every Yore
// program shares. Given to an app whose code opens or saves files.

import { bindSeam } from "../../seams.ts";
import { bindCompressionHost, hasCompressionHost } from "../../../../sdk/platform/compression.ts";
import { streamCompressionHost } from "../../../../sdk/platform/stream-compression.ts";
import { boundFileSystem } from "../../../../sdk/system/files/internal/files-binding.ts";
import { bunSqliteFileHost } from "../../../../sdk/system/files/internal/backends/bun-sqlite-host.ts";
import { createSqliteVersionStore } from "../../../../sdk/system/files/internal/backends/sqlite-versions.ts";
import { createRealFileVersions } from "../../../../sdk/system/files/internal/real-file-history.ts";
import { bindRealFileVersions } from "../../../../sdk/system/files/internal/real-file-versions.ts";
import { identityParticipants } from "../../../../sdk/system/files/internal/session-participants.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindFileVersions: SingleAppBinding = ({ app }) => {
  // The chunks a version is made of are stored compressed.
  const unbindCompression = bindSeam("bindCompressionHost", () =>
    // One a realm's host bound already (the test preload's) stays.
    hasCompressionHost() ? () => {} : bindCompressionHost(streamCompressionHost),
  );
  const unbind = bindSeam("bindRealFileVersions", () =>
    bindRealFileVersions(
      createRealFileVersions({
        store: createSqliteVersionStore(
          `${boundFileSystem().appDataRoot()}/versions.sqlite3`,
          bunSqliteFileHost,
        ),
        source: app.id,
        participants: identityParticipants,
      }),
    ),
  );
  return async () => {
    await unbind();
    unbindCompression();
  };
};
export default bindFileVersions;
