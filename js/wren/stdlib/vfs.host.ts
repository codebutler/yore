// The page-thread implementation of the VFS descriptor (vfs.ts), over
// js/vfs/index.ts. Errors (ENOENT, EROFS) propagate unchanged: their message
// is what the calling fiber aborts with.

import { implement } from "../bindings/define.ts";
import { list, mkdir, moveToTrash, readBlob, stat, write } from "../../vfs/index.ts";
import { VFS } from "./vfs.ts";

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  mid: "audio/midi",
  midi: "audio/midi",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  webm: "video/webm",
  pdf: "application/pdf",
};

function mimeForPath(path: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  return (ext && MIME_BY_EXT[ext]) || "application/octet-stream";
}

export const vfsHost = implement(VFS, {
  // Text records only; binary records ride readBlob.
  read: async ({ path }) => (await readBlob(path)).text(),
  write: async ({ path, body }) => {
    const entry = await write(path, { type: "txt", creator: "script", body });
    return { path: entry.path, id: entry.id };
  },
  readBlob: async ({ path }) => new Uint8Array(await (await readBlob(path)).arrayBuffer()),
  // Stored as a `file` record, with a mime guessed from the extension.
  writeBin: async ({ path, bytes }) => {
    const mime = mimeForPath(path);
    const entry = await write(path, {
      type: "file",
      creator: "script",
      blob: new Blob([bytes.slice()], { type: mime }),
      mime,
      size: bytes.byteLength,
    });
    return { path: entry.path, id: entry.id };
  },
  list: async ({ path }) =>
    (await list(path)).map((e) => ({ path: e.path, name: e.name, type: e.type, id: e.id })),
  stat: async ({ path }) => {
    const s = await stat(path).catch(() => null);
    return s ? { path: s.path, type: s.type, id: s.id } : null;
  },
  exists: async ({ path }) => !!(await stat(path).catch(() => null)),
  mkdir: async ({ path }) => {
    await mkdir(path);
  },
  moveToTrash: async ({ path }) => {
    await moveToTrash(path);
  },
});
