// Where the packages' own files are, for an app that installs or lists them.
import { bindPackageFileStore } from "../../../../sdk/system/packages/internal/file-store.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { bindSeam } from "../../seams.ts";
import { packageFilesFolder, packageFolder } from "../package-folder.ts";

const bindPackageFiles: SingleAppBinding = () =>
  bindSeam("bindPackageFileStore", () => bindPackageFileStore(packageFolder(packageFilesFolder())));
export default bindPackageFiles;
