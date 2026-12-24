// The files of a test that mocks files.ts, bound as the file system: what Sync
// changes only while it is as it was seen, over the paths of that test. Nobody
// else changes those meanwhile.

/** @import { FileSystemHost } from "../../files/internal/files-binding.ts" */
/** @import { Sight } from "../../files/internal/sight.ts" */
/** @import * as Files from "../../files.ts" */

/** @param {unknown} mocked The mocked module. @returns {FileSystemHost} */
export function filesWithSights(mocked) {
  const files = /** @type {typeof Files} */ (mocked);
  /** @param {string} path @returns {Promise<Sight>} */
  const sightOf = async (path) => {
    const parent = path.slice(0, path.lastIndexOf("/"));
    const [entry, folder] = [await files.stat(path), await files.stat(parent)];
    return {
      item: entry && {
        type: entry.type === "folder" ? "folder" : "file",
        size: entry.size,
        modifiedAt: entry.modifiedAt,
        isLink: false,
      },
      hasFolder: folder !== null,
      isAt: () => Promise.resolve(true),
      write: async (blob) => {
        await files.write(path, { type: "file", mime: "application/octet-stream", blob });
      },
      mkdir: async () => {
        await files.mkdir(path);
      },
      rename: async (name) => {
        const to = `${parent}/${name}`;
        await files.rename(path, to);
        return { left: await sightOf(path), there: await sightOf(to) };
      },
      moveToTrash: async () => {
        await files.moveToTrash(path);
      },
    };
  };
  return /** @type {FileSystemHost} */ (/** @type {unknown} */ ({ ...files, sightOf }));
}
