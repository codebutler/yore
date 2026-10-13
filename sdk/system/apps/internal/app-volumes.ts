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
}

export function appVolumes(
  userFs: UserFsBackend,
  catalog: NativeFileCatalog,
  listCategory?: (category: string) => CategorizedApp[],
  bundledWaps: readonly BundledWap[] = [],
): Mount[] {
  const bodies = new Map<string, Promise<string>>();
  const bundledBody = (url: string) => {
    let body = bodies.get(url);
    if (!body) {
      body = fetch(url).then((response) => {
        if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
        return response.text();
      });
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
        bundled.map(async ({ path, url, icon }) => ({
          type: "wap",
          name: path.slice(path.lastIndexOf("/") + 1),
          label: path.slice(path.lastIndexOf("/") + 1, -4),
          path,
          body: await bundledBody(url),
          creator: "wrench",
          mime: "application/x-yore-wap",
          launchable: true,
          icon: { base: icon },
        })),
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
  const native = nativeFileVolumes(catalog, listCategory, extraApps);
  return [
    { path: "/Apps", fs: native.apps },
    { path: "/System", fs: native.system },
  ];
}
