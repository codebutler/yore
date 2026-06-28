// isoFS — read-only VFS backend serving the contents of a mounted ISO
// 9660 image (parsed by vfs/iso9660.js). One instance per mounted disc;
// created and registered by js/vfs/iso-mount.js via vfs mount()/unmount().
//
// Bytes are never extracted up front: readBlob() slices the source Blob
// at the file's extent (files are contiguous in ISO 9660), so mounting
// a large image is instant and memory stays bounded by what's read.
//
// Ids: 'iso:<key>:<subPath>' — stable for the lifetime of the mount,
// gone after eject (the disc has no persistent identity).

const SECTOR = 2048;

const MIME_BY_EXT = {
  txt: "text/plain",
  md: "text/markdown",
  html: "text/html",
  htm: "text/html",
  json: "application/json",
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  mid: "audio/midi",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  mp4: "video/mp4",
};

function mimeFor(name) {
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
  return MIME_BY_EXT[ext] || "application/octet-stream";
}

/**
 * @param {{ blob: Blob, parsed: { volumeLabel: string, root: any }, key: string, rootName: string, icon?: string }} cfg
 */
export function createIsoFs({ blob, parsed, key, rootName, icon = "px-cd" }) {
  const idPrefix = "iso:" + key + ":";

  // Flatten the parsed tree into subPath → record once at mount time.
  // ISO directory trees are small; the file *bytes* stay lazy.
  const byPath = new Map();
  const childrenOf = new Map(); // subPath → record[]

  function recordFor(node, subPath) {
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

  function indexDir(node, subPath) {
    byPath.set(subPath, recordFor(node, subPath));
    const kids = [];
    for (const child of node.children || []) {
      const childPath = (subPath === "/" ? "" : subPath) + "/" + child.name;
      if (child.isDir) {
        indexDir(child, childPath);
      } else {
        byPath.set(childPath, recordFor(child, childPath));
      }
      kids.push(byPath.get(childPath));
    }
    childrenOf.set(subPath, kids);
  }
  indexDir(parsed.root, "/");

  function clean(rec) {
    if (!rec) return null;
    const { _lba, ...out } = rec;
    return out;
  }

  return {
    name: "isoFS",
    readOnly: true,
    isWritablePath: () => false,
    ownsId: (id) => typeof id === "string" && id.startsWith(idPrefix),

    async list(sub) {
      const kids = childrenOf.get(sub);
      if (!kids) {
        const err = new Error("ENOENT: " + sub);
        err.code = "ENOENT";
        throw err;
      }
      return kids.map(clean);
    },

    async stat(sub) {
      return clean(byPath.get(sub));
    },

    async statById(id) {
      if (!id.startsWith(idPrefix)) return null;
      return clean(byPath.get(id.slice(idPrefix.length)));
    },

    async pathFor(id) {
      if (!id.startsWith(idPrefix)) return null;
      const sub = id.slice(idPrefix.length);
      return byPath.has(sub) ? sub : null;
    },

    async readBlob(sub) {
      const rec = byPath.get(sub);
      if (!rec) {
        const err = new Error("ENOENT: " + sub);
        err.code = "ENOENT";
        throw err;
      }
      if (rec.type === "folder") {
        const err = new Error("EISDIR: " + sub);
        err.code = "EISDIR";
        throw err;
      }
      const off = rec._lba * SECTOR;
      // Lazy typed slice — does NOT read the bytes up front (slice keeps a view
      // on the source blob). Critical for big files like the vintage atlas
      // PMTiles (~2GB): the tiled renderer range-reads a few KB per visible tile
      // instead of materializing the whole archive into RAM at open.
      return blob.slice(off, off + rec.size, rec.mime);
    },
  };
}
