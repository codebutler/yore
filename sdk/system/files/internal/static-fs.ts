import { propertyAt } from "../../../std/record.ts";
// Read-only static filesystem backend. Given a flat sub-path → entries
// map, presents a folder tree to the VFS dispatcher and refuses mutation.
//
// Used for synthesized read-only subtrees (e.g. /Apps and /System), where
// each folder's contents come from a function (registry filter, manifest
// fetch, etc.) and nothing is user-editable.
//
// Spec:
//   mountPath  — full path this backend will be mounted at (e.g. '/Apps').
//   subtree    — { [sub]: () => entries[] }. `sub` is mount-relative
//                ('/' for the mount root, '/Accessories' for /Apps/Accessories, …).
//                Folder entries between known keys are synthesized.
//   dynamicSubtree — optional lookup for folders absent from `subtree`;
//                    return null when the folder does not exist.
//   xattrs     — optional { [sub]: { icon, … } } folder metadata for
//                the mount root and synthesized intermediate folders.
//                Exposed via xattrsFor(sub) so the dispatcher can also
//                use them when synthesizing the mount-point row from
//                a parent listing. A `hideIfEmpty: true` flag is
//                consumed here (never surfaced on entries): the folder
//                is omitted from its parent's listing while its subtree
//                function returns no entries. Direct stat/navigation still
//                resolves.
//
// Entry paths returned by subtree functions may be full (e.g.
// '/Apps/Accessories/Example.app') or mount-relative — the backend strips the
// mount prefix before handing them back to the dispatcher.

import { promiseFrom } from "../../../std/promise.ts";
import type { FileEntry } from "./entries.ts";

function basename(path: string) {
  if (path === "/" || path === "") return "";
  return path.slice(path.lastIndexOf("/") + 1);
}

function dirname(path: string) {
  if (path === "/" || path === "") return "/";
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

type StaticXattrs = Record<string, { hideIfEmpty?: boolean; [key: string]: unknown }>;

export function staticFs({
  mountPath,
  subtree,
  dynamicSubtree,
  xattrs = {},
}: {
  mountPath: string;
  subtree: Record<string, () => FileEntry[] | Promise<FileEntry[]>>;
  /** Optional folders whose contents are discovered after the mount is built. */
  dynamicSubtree?: (sub: string) => Promise<FileEntry[] | null>;
  xattrs?: StaticXattrs;
}) {
  async function entriesFor(sub: string): Promise<FileEntry[] | null> {
    const fn = propertyAt(subtree, sub);
    return fn ? fn() : ((await dynamicSubtree?.(sub)) ?? null);
  }

  function toSub(path: string) {
    if (!path) return "/";
    if (path === mountPath) return "/";
    if (path.startsWith(mountPath + "/")) return path.slice(mountPath.length);
    return path;
  }

  function stampId(entry: FileEntry): FileEntry {
    if (entry.id) return entry;
    const sub = entry.path || "/";
    const full = mountPath + (sub === "/" ? "" : sub);
    return { ...entry, id: "listing:" + full };
  }

  function relativize(entries: FileEntry[]) {
    return entries.map((e) => stampId({ ...e, path: toSub(e.path || "/") }));
  }

  function syntheticFolders(sub: string) {
    const childPrefix = sub === "/" ? "/" : sub + "/";
    const names = new Set<string>();
    for (const key of Object.keys(subtree)) {
      if (key === sub || !key.startsWith(childPrefix)) continue;
      const remainder = key.slice(childPrefix.length);
      if (!remainder) continue;
      const name = remainder.split("/")[0];
      if (name) names.add(name);
    }
    return [...names].map((name) => {
      const fullSub = childPrefix === "/" ? "/" + name : childPrefix + name;
      return folderEntry(fullSub);
    });
  }

  function folderEntry(sub: string) {
    const { hideIfEmpty: _hideIfEmpty, ...meta } = propertyAt(xattrs, sub) || {};
    return stampId({
      type: "folder",
      name: basename(sub),
      path: sub,
      ...meta,
    });
  }

  return {
    name: "staticFs",
    readOnly: true,
    isWritablePath() {
      return false;
    },
    xattrsFor(sub: string) {
      return propertyAt(xattrs, sub) || null;
    },

    async init() {},

    async list(sub: string) {
      // `hidden` leaves (former app labels) still stat, but stay out of listings.
      const entries = await entriesFor(sub);
      const leaves = entries ? relativize(entries).filter((e) => !e.hidden) : [];
      const folders = [];
      for (const f of syntheticFolders(sub)) {
        const fSub = f.path || "/";
        if (xattrs[fSub]?.hideIfEmpty) {
          const childFn = propertyAt(subtree, fSub);
          if (childFn && (await childFn()).length === 0) continue;
        }
        folders.push(f);
      }
      const seen = new Set(leaves.map((e) => e.name));
      return [...leaves, ...folders.filter((f) => !seen.has(f.name))];
    },

    async stat(sub: string) {
      if (sub === "/" || sub === "") return folderEntry("/");
      if (propertyAt(subtree, sub)) return folderEntry(sub);
      // Intermediate folder (a prefix of some deeper key).
      const subPrefix = sub + "/";
      for (const key of Object.keys(subtree)) {
        if (key.startsWith(subPrefix)) return folderEntry(sub);
      }
      if (dynamicSubtree && (await dynamicSubtree(sub)) !== null) return folderEntry(sub);
      // Leaf inside a known folder.
      const parentSub = dirname(sub);
      const parentEntries = await entriesFor(parentSub === "" ? "/" : parentSub);
      if (parentEntries) {
        const leaves = relativize(parentEntries);
        const hit = leaves.find((e) => e.name === basename(sub));
        if (hit) return hit;
      }
      return null;
    },

    async read(sub: string) {
      const r = await this.stat(sub);
      if (!r) throw new Error("ENOENT: " + sub);
      return r;
    },

    ownsId() {
      return false;
    },
    statById() {
      return promiseFrom(() => {
        return null;
      });
    },
    pathFor() {
      return promiseFrom(() => {
        return null;
      });
    },
  };
}
