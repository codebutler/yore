// The small pictures of neighbors' files, as `yore-netd` gives them to Yore's
// programs (../linux-app/neighbor-pictures.ts). They see those files as files,
// which cannot say that a picture of them can be had.
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { serveOnBus, type ServiceCalls } from "../../../sdk/platform/native/linux/service-bus.ts";
import { YoreError } from "../../../sdk/std/errors.ts";
import { bytesToBase64 } from "../../../sdk/std/internal/base64.ts";
import { PICTURES_SERVICE } from "../linux-app/neighbor-pictures.ts";
import type { NeighborsVolume } from "./volume.ts";

export interface PicturesOptions {
  /** Where the neighbors' folders are. */
  readonly root: string;
  readonly picture: NeighborsVolume["picture"];
}

/** What can be asked. `make` takes a name for the question, by which `drop` says
 *  that nobody waits for it any more. */
export function pictureCalls({ root, picture }: PicturesOptions): ServiceCalls {
  const asked = new Map<string, AbortController>();
  return {
    async make(id: unknown, path: unknown, px: unknown): Promise<string | null> {
      if (typeof id !== "string" || typeof path !== "string" || typeof px !== "number" || !(px > 0))
        throw new YoreError("That is no question about a picture", "EINVAL");
      if (!path.startsWith(`${root}/`)) throw new YoreError(path, "ENOENT");
      const waits = new AbortController();
      asked.set(id, waits);
      try {
        const made = await picture(path.slice(root.length), px, waits.signal);
        return made && bytesToBase64(new Uint8Array(await made.arrayBuffer()));
      } finally {
        asked.delete(id);
      }
    },
    drop(id: unknown): void {
      if (typeof id === "string") asked.get(id)?.abort();
    },
  };
}

export function startPicturesService(bus: DBusConnection, options: PicturesOptions): () => void {
  return serveOnBus(bus, PICTURES_SERVICE, { read: () => null, calls: pictureCalls(options) }).stop;
}
