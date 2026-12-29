// The small pictures of neighbors' files, for the programs that show the
// folders they are mounted in: `yore-netd` asks each file's owner for one
// (../linux-netd/pictures-service.ts), and nothing reads the file.
import { randomUUID } from "node:crypto";
import { sessionBusAddress } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { serviceOnBus, type BusService } from "../../../sdk/platform/native/linux/service-bus.ts";
import { YoreError } from "../../../sdk/std/errors.ts";
import { base64ToBytes } from "../../../sdk/std/internal/base64.ts";
import type { ThumbnailAsk } from "../../../sdk/system/files/internal/file-thumbnail.ts";
import { THUMBNAIL_TYPE } from "../../../sdk/system/neighbors/internal/protocol.ts";
import { lazyBus } from "./services/bus.ts";

export const PICTURES_SERVICE = "Pictures";

export interface NeighborPictures {
  /** The picture of the file at `path`, or null when it has none; rejects when
   *  there is no answer, or nobody waits any more. */
  readonly get: (path: string, ask: ThumbnailAsk) => Promise<Blob | null>;
  close(): void;
}

export function picturesFrom(service: Pick<BusService<null>, "ask">): NeighborPictures["get"] {
  return async (path, { px, signal }) => {
    const gone = () => new YoreError(`Nobody waits for the picture of ${path}`, "ECANCELLED");
    if (signal.aborted) throw gone();
    const id = randomUUID();
    const left = new Promise<never>((_, reject) => {
      signal.addEventListener(
        "abort",
        () => {
          reject(gone());
          service.ask("drop", id).catch(() => {});
        },
        { once: true },
      );
    });
    left.catch(() => {});
    const picture = await Promise.race([service.ask<string | null>("make", id, path, px), left]);
    return picture === null ? null : new Blob([base64ToBytes(picture)], { type: THUMBNAIL_TYPE });
  };
}

export function neighborPictures(): NeighborPictures {
  const bus = lazyBus(sessionBusAddress);
  const service = serviceOnBus<null>(() => bus.open(), PICTURES_SERVICE);
  return {
    get: picturesFrom(service),
    close() {
      service.dispose();
      bus.close();
    },
  };
}
