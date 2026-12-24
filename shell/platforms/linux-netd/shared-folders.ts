// Tells the file server (yore-share) what this computer shares, now and at each
// change: the folders and the name are Yore's records, which only this process
// reads for it.
import { join } from "node:path";
import {
  folderSharingFile,
  readFolderSharing,
  watchFile,
  writePrivately,
  type FolderSharingChoice,
} from "../../../sdk/platform/native/linux/folder-sharing.ts";
import {
  hostnameProp,
  sharedPathsProp,
  sharingEnabledProp,
} from "../../../sdk/system/neighbors/identity.ts";
import { shareNamesFor } from "../../../sdk/system/smb/internal/names.ts";
import {
  descriptionFile,
  NOTHING_SHARED,
  type SharingDescription,
} from "../linux-share/description.ts";

export function describeSharing(
  choice: FolderSharingChoice,
  computer: string,
  home: string,
  shared: readonly string[],
): SharingDescription {
  const { user, password } = choice;
  const paths = shared.map((path) => join(home, path));
  const names = shareNamesFor(paths.map((path) => path.slice(path.lastIndexOf("/") + 1)));
  return {
    computer,
    folders: paths.map((path, i) => ({
      name: names[i] ?? "",
      path,
      change: choice.change.includes(shared[i] ?? ""),
    })),
    network: choice.network && user && password ? { user, password } : null,
    machines: choice.machines,
  };
}

/** Withdraws what one that was killed left shared: the file server goes by it.
 *  False while another runs, whose folders these are. */
export async function withdrawShares(
  runtime: string,
  another: () => Promise<boolean>,
): Promise<boolean> {
  // When nobody can say, nothing stays shared.
  if (await another().catch(() => false)) return false;
  writePrivately(descriptionFile(runtime), NOTHING_SHARED);
  return true;
}

/** Keeps `$XDG_RUNTIME_DIR/yore/sharing.json` as things are; nothing is shared
 *  once it stops. */
export function publishSharing(options: {
  readonly home: string;
  readonly settings: string;
  readonly runtime: string;
}): () => void {
  const file = folderSharingFile(options.settings);
  const out = descriptionFile(options.runtime);
  let last = "";
  const write = (description: SharingDescription) => {
    const now = JSON.stringify(description);
    if (now === last) return;
    last = now;
    writePrivately(out, description);
  };
  const publish = () => {
    write(
      describeSharing(
        readFolderSharing(file),
        hostnameProp.get(),
        options.home,
        sharingEnabledProp.get() ? sharedPathsProp.get() : [],
      ),
    );
  };
  const stops = [
    hostnameProp.on(publish),
    sharedPathsProp.on(publish),
    sharingEnabledProp.on(publish),
    watchFile(file, publish),
  ];
  publish();
  return () => {
    for (const stop of stops) stop();
    write(NOTHING_SHARED);
  };
}
