// App-owned VFS composition. /Apps is a read-only view of bundled files and
// installed copies stored in Home; Wrench projects never live in this mount.
import type { UserFsBackend } from "../../files/internal/user-fs-contract.ts";
import type { Mount } from "../../files/internal/mount-table.ts";
import type { FileEntry } from "../../files/internal/entries.ts";
import type { CategorizedApp } from "./app-categories.ts";
import { nativeFileVolumes, type NativeFileCatalog } from "./native-file-volume.ts";
import { installedStorePath } from "../installed-paths.ts";

export interface BundledWap {
  readonly path: string;
  readonly url: string;
  readonly icon: string;
  readonly present: (body: string) => Record<string, unknown>;
}

export function appVolumes(
  userFs: UserFsBackend,
  catalog: NativeFileCatalog,
  listCategory?: (category: string) => CategorizedApp[],
  bundledWaps: readonly BundledWap[] = [],
  readBundledBody: (url: string) => Promise<string> = async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${String(response.status)}`);
    return response.text();
  },
): Mount[] {
  const bodies = new Map<string, Promise<string>>();
  const bundledBody = (url: string) => {
    let body = bodies.get(url);
    if (!body) {
      body = readBundledBody(url);
      bodies.set(url, body);
    }
    return body;
  };
  const extraApps = async (sub: string): Promise<FileEntry[]> => {
    const folder = `/Apps${sub === "/" ? "" : sub}`;
    const stored = installedStorePath(folder).slice("/Home".length);
    const installed = await userFs.list(stored).catch(() => []);
    const bundled = bundledWaps.filter(
      (item) => item.path.slice(0, item.path.lastIndexOf("/")) === folder,
    );
    return [
      ...(await Promise.all(
        bundled.map(async ({ path, url, icon, present }) => {
          const body = await bundledBody(url);
          let presentation: Record<string, unknown>;
          try {
            presentation = present(body);
          } catch (error) {
            presentation = {
              launchable: false,
              appError: error instanceof Error ? error.message : String(error),
            };
          }
          return {
            type: "wap",
            name: path.slice(path.lastIndexOf("/") + 1),
            label: path.slice(path.lastIndexOf("/") + 1, -4),
            path,
            body,
            creator: "wrench",
            mime: "application/x-yore-wap",
            icon: { base: icon },
            ...presentation,
          };
        }),
      )),
      ...installed.map((entry) => ({
        ...entry,
        id: undefined,
        parentId: undefined,
        parent: undefined,
        path: folder + "/" + entry.name,
        writable: false,
      })),
    ];
  };
  const dynamicApps = async (sub: string): Promise<FileEntry[] | null> => {
    const folder = `/Apps${sub === "/" ? "" : sub}`;
    const stored = installedStorePath(folder).slice("/Home".length);
    if ((await userFs.stat(stored))?.type !== "folder") return null;
    return extraApps(sub);
  };
  const native = nativeFileVolumes(catalog, listCategory, extraApps, dynamicApps);
  return [
    { path: "/Apps", fs: native.apps },
    { path: "/System", fs: native.system },
  ];
}
