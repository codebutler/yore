// App-owned VFS composition. Filesystem dispatch knows only mounted backends;
// this module chooses where native virtual files and editable installs live.
import { unionFs } from "../../files/internal/union-fs.ts";
import type { UserFsBackend } from "../../files/internal/user-fs-contract.ts";
import type { Mount } from "../../files/internal/mount-table.ts";
import type { CategorizedApp } from "./app-categories.ts";
import { nativeFileVolumes, type NativeFileCatalog } from "./native-file-volume.ts";

export function appVolumes(
  userFs: UserFsBackend,
  catalog: NativeFileCatalog,
  listCategory?: (category: string) => CategorizedApp[],
): Mount[] {
  const native = nativeFileVolumes(catalog, listCategory);
  return [
    {
      path: "/Apps",
      fs: unionFs(userFs, native.apps, {
        storageRoot: "/Library/Installed Apps",
        idPrefix: "apps:",
      }),
    },
    { path: "/System", fs: native.system },
  ];
}
