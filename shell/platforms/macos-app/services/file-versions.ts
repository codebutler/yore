// The versions of the user's files (Version History, Revert to, the History
// panel's Saved part): one store in the user's data folder, which every Yore
// program shares. Given to an app whose code opens or saves files.

import { bindSeam } from "../../seams.ts";
import { bindCompressionHost, hasCompressionHost } from "../../../../sdk/platform/compression.ts";
import { streamCompressionHost } from "../../../../sdk/platform/stream-compression.ts";
import { boundFileSystem } from "../../../../sdk/system/files/internal/files-binding.ts";
import { bindRealFileVersions } from "../../../../sdk/system/files/internal/real-file-versions.ts";
import { createUserFileVersions } from "../../user-file-versions.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindFileVersions: SingleAppBinding = ({ app }) => {
  // The chunks a version is made of are stored compressed.
  const unbindCompression = bindSeam("bindCompressionHost", () =>
    // One a realm's host bound already (the test preload's) stays.
    hasCompressionHost() ? () => {} : bindCompressionHost(streamCompressionHost),
  );
  const unbind = bindSeam("bindRealFileVersions", () =>
    bindRealFileVersions(createUserFileVersions(boundFileSystem().appDataRoot(), app.id)),
  );
  return async () => {
    await unbind();
    unbindCompression();
  };
};
export default bindFileVersions;
