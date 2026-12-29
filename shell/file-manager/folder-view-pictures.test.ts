import { expect, spyOn, test } from "bun:test";
import { Window } from "../../sdk/gui/toolkit.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { bindThumbnailEngine } from "../../sdk/platform/thumbnails.ts";
import * as apps from "../../sdk/system/apps.ts";
import * as files from "../../sdk/system/files.ts";
import * as binding from "../../sdk/system/files/internal/files-binding.ts";
import {
  bindFileSystem,
  type FileSystemHost,
} from "../../sdk/system/files/internal/files-binding.ts";
import type { ThumbnailAsk } from "../../sdk/system/files/internal/file-thumbnail.ts";
import { createFolderView } from "./folder-view.ts";

const all = (node: WidgetNode): WidgetNode[] => [node, ...node.childNodes.flatMap(all)];
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

function png(): Blob {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  bytes[19] = bytes[23] = 9;
  return new Blob([bytes]);
}

for (const viewMode of ["list", "columns"] as const)
  test(`${viewMode}: a row asks for its picture while it shows`, async () => {
    const asks = new Map<string, { signal: AbortSignal; answer: (picture: Blob) => void }>();
    let count = 0;
    const unbind = [
      bindTestStorage(new Map()),
      bindFileSystem({
        watch: () => ({ cancel() {} }),
        thumbnail(path: string, ask: ThumbnailAsk) {
          count++;
          return new Promise<Blob>((answer) => asks.set(path, { signal: ask.signal, answer }));
        },
      } as unknown as FileSystemHost),
      bindThumbnailEngine({
        movies: true,
        render: (_source, px) =>
          Promise.resolve({ width: px, height: px, data: new Uint8ClampedArray(px * px * 4) }),
      }),
    ];
    const names = Array.from({ length: 30 }, (_, at) => `${String(at + 10)}.png`);
    const folder = `/Neighbors/${viewMode}`;
    const listed = names.map((name) => {
      const path = `${folder}/${name}`;
      return { id: path, path, name, type: "image", modifiedAt: 1 };
    });
    const spies = [
      spyOn(binding, "listForView").mockResolvedValue(listed),
      spyOn(files, "isWritablePath").mockReturnValue(false),
      spyOn(apps, "iconForType").mockReturnValue("px-image"),
    ];
    const host = recordingEnvironment();
    const win = new Window({ frame: { name: `pictures-${viewMode}` } });
    host.environment.mount(win);
    const view = createFolderView({ path: folder, viewMode, readOnly: true });
    view.mountInto(win);
    win.visible(true);
    try {
      let glyphs: WidgetNode[] = [];
      for (let tries = 0; tries < 20 && !glyphs.length; tries++) {
        await turn();
        glyphs = all(win).filter((node) => node.state.interactions.visibility);
      }
      expect(glyphs).toHaveLength(30);
      const show = async (at: number, visible: boolean) => {
        host.renderer.emit({ type: "visibility", id: glyphs[at]?.id ?? "", visible });
        await turn();
      };
      expect(count).toBe(0);
      await show(0, true);
      await show(7, true);
      expect([...asks.keys()]).toEqual([`${folder}/10.png`, `${folder}/17.png`]);
      // One that leaves no longer waits, and asks anew when it comes back.
      await show(7, false);
      expect(asks.get(`${folder}/17.png`)?.signal.aborted).toBe(true);
      expect(asks.get(`${folder}/10.png`)?.signal.aborted).toBe(false);
      await show(7, true);
      expect(count).toBe(3);
      // One that has its picture does not.
      asks.get(`${folder}/10.png`)?.answer(png());
      await turn();
      await turn();
      expect(glyphs[0]?.state.content.glyph).toMatchObject({ spec: { pixels: { width: 18 } } });
      await show(0, false);
      await show(0, true);
      expect(count).toBe(3);
      view.destroy();
      expect(count).toBe(3);
    } finally {
      view.destroy();
      win.dispose();
      for (const spy of spies) spy.mockRestore();
      for (const one of unbind) one();
    }
  });
