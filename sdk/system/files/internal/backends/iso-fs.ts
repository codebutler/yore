// isoFS — read-only VFS backend serving the contents of a mounted ISO
// 9660 image (parsed by vfs/iso9660.js). One instance per mounted disc;
// created and registered by sdk/system/files/internal/iso-mount.js via vfs mount()/unmount().
//
// Bytes are never extracted up front: readBlob() slices the source Blob
// at the file's extent (files are contiguous in ISO 9660), so mounting
// a large image is instant and memory stays bounded by what's read.
//
// Ids: 'iso:<key>:<subPath>' — stable for the lifetime of the mount,
// gone after eject (the disc has no persistent identity).

import { promiseFrom } from "../../../../std/promise.ts";
import { mimeForName as mimeFor } from "../mime.ts";
import type { IsoNode } from "../iso9660.ts";

const SECTOR = 2048;

// A folder record (no size/mime — ISO 9660 doesn't size directories the way
// files are sized) or a file record; file records carry `_lba` internally
// (stripped by clean() before a record ever leaves this module).
interface FolderRecord {
  id: string;
  type: "folder";
  name: string;
  path: string;
  icon?: string;
}
interface FileRecord {
  id: string;
  type: "file";
  name: string;
  origName: string;
  path: string;
  size: number;
  mime: string;
  _lba: number;
}
type IsoRecord = FolderRecord | FileRecord;

export function createIsoFs({
  blob,
  parsed,
  key,
  rootName,
  icon = "px-cd",
}: {
  blob: Blob;
  parsed: { volumeLabel: string; root: IsoNode };
  key: string;
  rootName: string;
  icon?: string;
}) {
  const idPrefix = "iso:" + key + ":";

  // Flatten the parsed tree into subPath → record once at mount time.
  // ISO directory trees are small; the file *bytes* stay lazy.
  const byPath = new Map<string, IsoRecord>();
  const childrenOf = new Map<string, IsoRecord[]>(); // subPath → record[]

  function recordFor(node: IsoNode, subPath: string): IsoRecord {
    if (node.isDir) {
      return {
        id: idPrefix + subPath,
        type: "folder",
        name: subPath === "/" ? rootName : node.name,
        path: subPath,
        ...(subPath === "/" ? { icon } : {}),
      };
    }
    return {
      id: idPrefix + subPath,
      type: "file",
      name: node.name,
      origName: node.name,
      path: subPath,
      size: node.size,
      mime: mimeFor(node.name),
      _lba: node.lba,
    };
  }

  function indexDir(node: IsoNode, subPath: string) {
    byPath.set(subPath, recordFor(node, subPath));
    const kids: IsoRecord[] = [];
    for (const child of node.children || []) {
      const childPath = (subPath === "/" ? "" : subPath) + "/" + child.name;
      if (child.isDir) {
        indexDir(child, childPath);
      } else {
        byPath.set(childPath, recordFor(child, childPath));
      }
      const kid = byPath.get(childPath);
      if (kid) kids.push(kid);
    }
    childrenOf.set(subPath, kids);
  }
  indexDir(parsed.root, "/");

  function clean(rec: IsoRecord | undefined) {
    if (!rec) return null;
    if (rec.type === "file") {
      const { _lba: _unused, ...out } = rec;
      return out;
    }
    return rec;
  }

  return {
    name: "isoFS",
    readOnly: true,
    isWritablePath: () => false,
    ownsId: (id: string) => typeof id === "string" && id.startsWith(idPrefix),

    list(sub: string) {
      return promiseFrom(() => {
        const kids = childrenOf.get(sub);
        if (!kids) {
          throw new YoreError(`No such directory: ${sub}`, "ENOENT");
        }
        return kids.map(clean);
      });
    },

    stat(sub: string) {
      return promiseFrom(() => {
        return clean(byPath.get(sub));
      });
    },

    statById(id: string) {
      return promiseFrom(() => {
        if (!id.startsWith(idPrefix)) return null;
        return clean(byPath.get(id.slice(idPrefix.length)));
      });
    },

    pathFor(id: string) {
      return promiseFrom(() => {
        if (!id.startsWith(idPrefix)) return null;
        const sub = id.slice(idPrefix.length);
        return byPath.has(sub) ? sub : null;
      });
    },

    readBlob(sub: string) {
      return promiseFrom(() => {
        const rec = byPath.get(sub);
        if (!rec) {
          throw new YoreError(`No such file: ${sub}`, "ENOENT");
        }
        if (rec.type === "folder") {
          throw new YoreError(`Is a directory: ${sub}`, "EISDIR");
        }
        const off = rec._lba * SECTOR;
        // Lazy typed slice — does NOT read the bytes up front (slice keeps a view
        // on the source blob). Critical for big files like an Atlas disc's
        // streets.bin or an overlay's PMTiles: the map range-reads a few KB per visible tile
        // instead of materializing the whole archive into RAM at open.
        return blob.slice(off, off + rec.size, rec.mime);
      });
    },
  };
}
import { YoreError } from "../../../../std/errors.ts";
