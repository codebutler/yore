import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { createNativeVfs } from "../../sdk/system/apps/internal/native-app-vfs.ts";
import * as apps from "../../sdk/system/apps.ts";
import { bindFileSystem } from "../../sdk/system/files/internal/files-binding.ts";
import {
  beginFileExports,
  ELSEWHERE_EXPORT_REFUSAL,
  prepareFileDragSnapshot,
} from "../../sdk/system/files/internal/file-transfer.ts";
import type { BackendFs } from "../../sdk/system/files/internal/mount-table.ts";
import { createFolderView } from "./folder-view.ts";

const all = (node: WidgetNode): WidgetNode[] => [node, ...node.childNodes.flatMap(all)];
const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

/** What was asked of the other computer. */
let asked: string[] = [];
const names: Record<string, object[]> = {
  "/": [
    { id: "far:photo", name: "photo.png", type: "image", path: "/photo.png" },
    { id: "far:album", name: "Album", type: "folder", path: "/Album" },
  ],
  "/Album": [{ id: "far:one", name: "one.png", type: "image", path: "/Album/one.png" }],
};
const note = <T>(what: string, answer: T): Promise<T> => {
  asked.push(what);
  return Promise.resolve(answer);
};
const far: BackendFs = {
  elsewhere: true,
  list: (sub) => note(`list ${sub}`, names[sub] ?? []),
  stat: (sub) =>
    note(
      `stat ${sub}`,
      Object.values(names)
        .flat()
        .find((one) => "path" in one && one.path === sub),
    ),
  readBlob: (sub) => note(`read ${sub}`, new Blob(["far"])),
  isWritablePath: () => false,
};

let root = "";
let vfs: ReturnType<typeof createNativeVfs>;
const undo: (() => unknown)[] = [];
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "yore-folder-drag-"));
  vfs = createNativeVfs({ rootDirectory: root, catalog: [] });
  await vfs.init();
  vfs.mount("/Far", far);
  const glyph = spyOn(apps, "iconForType").mockReturnValue("px-image");
  undo.push(bindFileSystem(vfs), bindTestStorage(new Map()), () => {
    glyph.mockRestore();
  });
  beginFileExports();
  await vfs.mkdir("/Home/Documents/Near");
  await vfs.writeBlob("/Home/Documents/Near/near.txt", new Blob(["near"], { type: "text/plain" }));
});
afterAll(async () => {
  for (const one of undo) one();
  await vfs.dispose();
  await rm(root, { recursive: true, force: true });
});

/** Shows a folder and gives the widgets a drag may start from. */
async function shown(path: string, viewMode: "icons" | "list" | "columns", count: number) {
  const host = recordingEnvironment(600);
  const win = new Window({ frame: { name: `drag-${viewMode}` } });
  host.environment.mount(win);
  const view = createFolderView({ path, viewMode });
  view.mountInto(win);
  win.visible(true);
  let sources: WidgetNode[] = [];
  for (let tries = 0; tries < 50 && sources.length < count; tries++) {
    await wait();
    sources = all(win).filter((node) => node.state.interactions.fileDragSource);
  }
  expect(sources).toHaveLength(count);
  return {
    sources,
    view,
    /** What takes files for the folder. */
    target: () => all(win).find((node) => node.state.interactions.fileDropInto === path),
    async hoverAndDrag(source: WidgetNode) {
      const { id } = source;
      host.renderer.emit({ type: "file-drag-prepare", id });
      await wait();
      const started = host.renderer.emit({ type: "file-drag-start", id });
      host.renderer.emit({ type: "file-drag-end", id });
      return started;
    },
    /** Begins to drag, and gives what ends it. */
    async drag({ id }: WidgetNode) {
      host.renderer.emit({ type: "file-drag-prepare", id });
      await wait();
      host.renderer.emit({ type: "file-drag-start", id });
      return () => {
        host.renderer.emit({ type: "file-drag-end", id });
      };
    },
    close() {
      view.destroy();
      win.dispose();
    },
  };
}

for (const viewMode of ["icons", "list", "columns"] as const)
  test(`${viewMode}: the pointer over a file or a folder elsewhere asks for nothing`, async () => {
    const view = await shown("/Far", viewMode, 2);
    try {
      asked = [];
      const paths = [];
      for (const source of view.sources) {
        const started = await view.hoverAndDrag(source);
        // The drag goes by path inside Yore, and takes nothing out of it.
        expect(started).toMatchObject({ export: null, exportRefused: true });
        if (started.type === "file-drag-start") paths.push(...started.paths);
      }
      expect(paths.sort()).toEqual(["/Far/Album", "/Far/photo.png"]);
      expect(asked).toEqual([]);
    } finally {
      view.close();
    }
  });

test("a file here is still made ready to leave", async () => {
  const view = await shown("/Home/Documents/Near", "list", 1);
  try {
    const [source] = view.sources;
    if (!source) throw new Error("no row");
    expect(await view.hoverAndDrag(source)).toMatchObject({
      paths: ["/Home/Documents/Near/near.txt"],
      export: { download: { name: "near.txt", bytes: new TextEncoder().encode("near") } },
    });
  } finally {
    view.close();
  }
});

for (const viewMode of ["icons", "list"] as const) {
  test(`${viewMode}: a folder takes files while it is listed anew`, async () => {
    const shows = await shown("/Home/Documents/Near", viewMode, 1);
    const real = vfs.list.bind(vfs);
    let answer = () => {};
    const isAsked = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const list = spyOn(vfs, "list").mockImplementation(async (path) => {
      await isAsked;
      return real(path);
    });
    try {
      const before = shows.target();
      expect(before).toBeDefined();
      // (Draws the folder anew.)
      shows.view.setSelection(["/Home/Documents/Near/near.txt"]);
      await wait();
      expect(list).toHaveBeenCalled();
      expect(shows.target()).toBe(before);
      answer();
      for (let tries = 0; tries < 50 && shows.target() === before; tries++) await wait();
      // Another widget has its place, for the same folder.
      expect(shows.target()).toBeDefined();
      expect(shows.target()).not.toBe(before);
    } finally {
      answer();
      list.mockRestore();
      shows.close();
    }
  });

  test(`${viewMode}: what others change waits for the end of a drag`, async () => {
    const folder = `/Home/Documents/Dragged ${viewMode}`;
    await vfs.mkdir(folder);
    await vfs.writeText(`${folder}/one.txt`, "1");
    const shows = await shown(folder, viewMode, 1);
    try {
      const [source] = shows.sources;
      if (!source) throw new Error("nothing to drag");
      const end = await shows.drag(source);
      const target = shows.target();
      await vfs.writeText(`${folder}/two.txt`, "2");
      await wait(500);
      expect(shows.view.getEntry(`${folder}/two.txt`)).toBeUndefined();
      end();
      for (let tries = 0; tries < 100 && !shows.view.getEntry(`${folder}/two.txt`); tries++)
        await wait();
      expect(shows.view.getEntry(`${folder}/two.txt`)).toBeDefined();
      // What is let go on the folder still has where to go.
      expect(shows.target()).toBe(target);
    } finally {
      shows.close();
    }
  });
}

test("with a file elsewhere in the selection, none of it is read", async () => {
  asked = [];
  const read = spyOn(vfs, "readBlob");
  const refused = { refused: ELSEWHERE_EXPORT_REFUSAL };
  expect(
    await prepareFileDragSnapshot(["/Home/Documents/Near/near.txt", "/Far/photo.png"]),
  ).toEqual(refused);
  // Nor by way of a folder that holds the other computer's.
  expect(await prepareFileDragSnapshot(["/Far"])).toEqual(refused);
  expect(read).not.toHaveBeenCalled();
  expect(asked).toEqual([]);
});
