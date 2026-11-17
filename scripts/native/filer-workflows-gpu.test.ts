import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;
gpu(
  "shared Metal Filer imports, duplicates, restores and confirms permanent deletion",
  async () => {
    const { startNativeDesktop, createNativeStorage } = await import("./desktop.ts");
    const { DesktopInputRouter } =
      await import("../../sdk/system/windows/internal/desktop-input-router.ts");
    const { Window } = await import("../../sdk/gui/toolkit.ts");
    const files = await import("../../sdk/system/files.ts");
    const { prepareFileDragExport, prepareFileDragSnapshot } =
      await import("../../sdk/system/files/internal/file-transfer.ts");
    const profile = await mkdtemp(join(tmpdir(), "yore-filer-gpu-"));
    const storage = createNativeStorage(profile);
    storage.local.set("yore.saver.disabled", "1");
    storage.local.set("yore.welcome.disabled", "1");
    storage.dispose();
    const desktop = await startNativeDesktop({
      library: required(library, "scripts/native/filer-workflows-gpu.test.ts:24"),
      profile,
      bootUser: "Filer Test",
    });
    const router = new DesktopInputRouter(desktop.renderer.host.inputRoots, desktop.owner.windows, {
      captureCancellation: () => desktop.renderer.keyboard.captureCancellation(),
      dispatch: (sample) =>
        desktop.renderer.keyboard.dispatch({
          ...sample,
          ...sample.modifiers,
          inText: false,
          preventDefault() {},
          consume() {},
        }),
    });
    const draw = async () => {
      while (desktop.renderer.window.poll().inFlight >= 2) await Bun.sleep(1);
      desktop.renderer.host.drawNow();
    };
    const pointFor = (text: string) => {
      for (const root of [...desktop.renderer.host.inputRoots.snapshot().roots].reverse()) {
        const tree = desktop.renderer.host.renderer.tree(root.rootId);
        let point: { x: number; y: number } | null = null;
        tree.scene.walk((node) => {
          if (node.state.content.text !== text && node.state.semantics.label !== text) return;
          const rect = tree.visualRect(node.id);
          if (!point && rect.width && rect.height)
            point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        });
        const readPoint = (): typeof point => point;
        const found = readPoint();
        if (found) return found;
      }
      throw new Error(`Missing rendered control: ${text}`);
    };
    const click = async (text: string, button = 0) => {
      await draw();
      const point = pointFor(text);
      for (const type of ["down", "up"] as const)
        router.pointer(
          {
            ...point,
            type,
            button,
            buttons: type === "down" ? (button === 2 ? 2 : 1) : 0,
            pointerId: 53,
            pointerType: "mouse",
          },
          { current: () => true },
        );
      await Bun.sleep(120);
    };
    const waitFor = async (check: () => Promise<boolean>) => {
      for (let i = 0; i < 150; i++) {
        if (await check()) return;
        await Bun.sleep(20);
      }
      throw new Error("Filer state did not settle");
    };
    try {
      await desktop.ready;
      const folder = "/Home/Documents";
      const opened = await (await import("../../apps/filer/filer-window.ts")).openFiler(folder);
      expect(opened).toBeInstanceOf(Window);
      const win = opened as InstanceType<typeof Window>;
      await Bun.sleep(150);
      await draw();
      const dropPoint = () => {
        const tree = desktop.renderer.host.renderer.tree(windowSystem(win).frameId());
        let point: { x: number; y: number } | null = null;
        let area = 0;
        tree.scene.walk((node) => {
          if (!node.state.interactions.fileDropTarget) return;
          const rect = tree.visualRect(node.id);
          if (rect.width * rect.height > area) {
            area = rect.width * rect.height;
            point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
          }
        });
        const readPoint = (): typeof point => point;
        const found = readPoint();
        if (!found) throw new Error("Missing Filer drop target");
        return found;
      };
      const point = dropPoint();
      const receive = desktop.renderer.host.renderer.acceptExternalFileDrop(point.x, point.y);
      expect(receive).not.toBeNull();
      const bytes = new TextEncoder().encode("Filer bytes\n");
      expect(
        required(
          receive,
          "scripts/native/filer-workflows-gpu.test.ts:108",
        )([{ name: "journey", mime: "text/plain", bytes }]),
      ).toBe(true);
      await waitFor(async () => !!(await files.stat(folder + "/journey")));
      const id = required(
        required(
          await files.stat(folder + "/journey"),
          "scripts/native/filer-workflows-gpu.test.ts:110",
        ).id,
        "scripts/native/filer-workflows-gpu.test.ts:110",
      );
      await draw();
      const folderPoint = dropPoint();
      const receiveFolder = desktop.renderer.host.renderer.acceptExternalFileDrop(
        folderPoint.x,
        folderPoint.y,
      );
      expect(receiveFolder).not.toBeNull();
      expect(
        required(
          receiveFolder,
          "scripts/native/filer-workflows-gpu.test.ts:119",
        )([
          {
            name: "Project",
            children: [
              { name: "empty", children: [] },
              {
                name: "data.bin",
                mime: "application/octet-stream",
                bytes: new Uint8Array([0, 255, 3]),
              },
            ],
          },
        ]),
      ).toBe(true);
      await waitFor(async () => !!(await files.stat(folder + "/Project")));
      await click("Project", 2);
      await click("Duplicate");
      await waitFor(async () => !!(await files.stat(folder + "/Project copy")));
      expect(await files.list(folder + "/Project copy/empty")).toEqual([]);
      expect(
        new Uint8Array(
          await required(
            await files.readBlob(folder + "/Project copy/data.bin"),
            "scripts/native/filer-workflows-gpu.test.ts:140",
          ).arrayBuffer(),
        ),
      ).toEqual(new Uint8Array([0, 255, 3]));
      const folderExport = await prepareFileDragSnapshot([folder + "/Project copy"]);
      if (!folderExport || "refused" in folderExport)
        throw new Error("Filer directory export was refused or absent");
      expect(folderExport.download.name).toBe("Project copy.zip");
      expect(folderExport.files).toHaveLength(1);
      const exportedFolder = required(folderExport.files.at(0), "Filer directory export is empty");
      expect(exportedFolder.name).toBe("Project copy");
      if (!("children" in exportedFolder))
        throw new Error("Filer exported a file instead of the directory");
      expect(exportedFolder.children.find((child) => child.name === "empty")).toEqual({
        name: "empty",
        children: [],
      });
      expect(exportedFolder.children.find((child) => child.name === "data.bin")).toEqual({
        name: "data.bin",
        mime: "application/octet-stream",
        bytes: new Uint8Array([0, 255, 3]),
      });
      // Exercise the actual tree ABI admission. No AppKit mouse gesture exists
      // in this retained-input test, so it correctly declines the OS session.
      expect(
        desktop.renderer.window.exportFiles(
          required(folderExport, "scripts/native/filer-workflows-gpu.test.ts:160").files,
        ),
      ).toBe(false);
      if (process.env.YORE_DIRECTORY_SCREENSHOT) {
        await draw();
        await Bun.write(process.env.YORE_DIRECTORY_SCREENSHOT, desktop.renderer.screenshot());
      }

      await click("journey", 2);
      let renameDisabled = false;
      let renameFound = false;
      for (const root of desktop.renderer.host.inputRoots.snapshot().roots) {
        const tree = desktop.renderer.host.renderer.tree(root.rootId);
        tree.scene.walk((node) => {
          if (node.state.content.text === "Rename") {
            renameFound = true;
            let current = node;
            for (;;) {
              if (current.state.paint.pointerEvents === "none") renameDisabled = true;
              if (current.parent === null) break;
              current = tree.scene.get(current.parent);
            }
          }
        });
      }
      expect(renameFound).toBe(true);
      const { desktopEnvironment } =
        await import("../../sdk/system/environment/internal/ui-environment.ts");
      expect(renameDisabled).toBe(desktopEnvironment().services.textInput !== true);
      await click("Duplicate");
      await waitFor(async () => !!(await files.stat(folder + "/journey copy")));
      const copy = required(
        await files.stat(folder + "/journey copy"),
        "scripts/native/filer-workflows-gpu.test.ts:189",
      );
      expect(copy.id).not.toBe(id);
      expect(
        (await prepareFileDragExport(required(copy.path, "Copied file has a path")))?.bytes,
      ).toEqual(bytes);
      await click("journey", 2);
      await click("Move to Trash");
      await waitFor(async () => (await files.pathFor(id)) === "/Home/Trash/journey");
      await (await import("../../apps/filer/filer-window.ts")).openFiler("/Home/Trash");
      await Bun.sleep(150);
      await click("journey", 2);
      await click("Restore");
      await waitFor(async () => (await files.pathFor(id)) === folder + "/journey");
      expect((await prepareFileDragExport(folder + "/journey"))?.bytes).toEqual(bytes);
      await files.moveToTrash(folder + "/journey");
      const { confirmEmptyTrash } = await import("../../shell/file-manager/file-operations.ts");
      const cancelled = confirmEmptyTrash();
      await Bun.sleep(120);
      await click("Cancel");
      await cancelled;
      expect(await files.statById(id)).not.toBeNull();
      const confirmed = confirmEmptyTrash();
      await Bun.sleep(120);
      // A restored item and a newly trashed item were not authorized for deletion.
      await files.restoreFromTrash("/Home/Trash/journey");
      const late = await files.write("/Home/Trash/late", { type: "txt", body: "keep" });
      await click("Empty Trash");
      await confirmed;
      expect(await files.pathFor(id)).toBe(folder + "/journey");
      expect(
        await files.statById(required(late.id, "scripts/native/filer-workflows-gpu.test.ts:216")),
      ).not.toBeNull();
      await files.moveToTrash(folder + "/journey");
      const finalConfirmation = confirmEmptyTrash();
      await Bun.sleep(650);
      await draw();
      if (process.env.YORE_FILER_SCREENSHOT)
        await Bun.write(process.env.YORE_FILER_SCREENSHOT, desktop.renderer.screenshot());
      await click("Empty Trash");
      await finalConfirmation;
      expect(await files.statById(id)).toBeNull();
      expect(
        await files.statById(required(copy.id, "scripts/native/filer-workflows-gpu.test.ts:226")),
      ).not.toBeNull();
    } finally {
      await Bun.sleep(200);
      router.dispose();
      await desktop.dispose();
      await desktop.closed;
      expect(desktop.renderer.native.resources).toBe(0);
      await rm(profile, { recursive: true });
    }
  },
  30000,
);
