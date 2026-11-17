import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;
gpu(
  "real shared desktop Brush saves, shows session history, and reopens SQLite bytes",
  async () => {
    const { startNativeDesktop, createNativeStorage } = await import("./desktop.ts");
    const { Canvas } = await import("../../sdk/gui/toolkit.ts");
    const { getWindowInstance } =
      await import("../../sdk/system/windows/internal/window-instance.ts");
    const { brushWindowInstanceKey } = await import("../../apps/brush/brush-window.ts");
    const root = await mkdtemp(join(tmpdir(), "yore-shared-files-gpu-"));
    const profile = join(root, "profile");
    await mkdir(profile);
    const preferences = createNativeStorage(profile);
    preferences.local.set("yore.saver.disabled", "1");
    preferences.local.set("yore.welcome.disabled", "1");
    preferences.dispose();
    const desktop = await startNativeDesktop({
      library: required(library, "scripts/native/shared-filesystem-gpu.test.ts:24"),
      profile,
      bootUser: "Files Test",
    });
    let id = "",
      body = "";
    try {
      await desktop.ready;
      const apps = await import("../../sdk/system/apps.ts");
      const files = await import("../../sdk/system/files.ts");
      const docs = await import("../../sdk/system/documents.ts");
      const path = "/Home/Documents/Shared History.png";
      await apps.openApp("brush", path);
      const win = required(
        apps.appWindows("brush")[0],
        "scripts/native/shared-filesystem-gpu.test.ts:37",
      );
      const entry = required(
        getWindowInstance(win, brushWindowInstanceKey),
        "scripts/native/shared-filesystem-gpu.test.ts:38",
      );
      await required(entry.driver, "scripts/native/shared-filesystem-gpu.test.ts:39").ready;
      desktop.renderer.host.drawNow();
      const tree = desktop.renderer.host.renderer.tree(win.frameId());
      const walk = (widget: (typeof win.childNodes)[number]): (typeof win.childNodes)[number][] => [
        widget,
        ...widget.childNodes.flatMap(walk),
      ];
      const canvas = required(
        walk(entry.view.canvasHost).find(
          (widget) =>
            widget instanceof Canvas && widget.state.content.canvasSurface?.profile === "drawing",
        ),
        "scripts/native/shared-filesystem-gpu.test.ts:46",
      );
      const bounds = tree.visualRect(canvas.id);
      expect(bounds.width).toBeGreaterThan(100);
      const pointer = (type: "down" | "move" | "up", x: number, y: number) =>
        desktop.renderer.host.renderer.pointer(tree, {
          type,
          x: bounds.left + x,
          y: bounds.top + y,
          pointerId: 37,
          button: 0,
          buttons: type === "up" ? 0 : 1,
        });
      pointer("down", 30, 40);
      pointer("move", 100, 90);
      pointer("move", 180, 40);
      pointer("up", 180, 40);
      await required(entry.driver, "scripts/native/shared-filesystem-gpu.test.ts:65").flushSave();
      const saved = await files.read(path);
      id = required(saved.id, "scripts/native/shared-filesystem-gpu.test.ts:67");
      const blob = await files.readBlob(path);
      expect(blob.type).toBe("image/png");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      body = `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
      const checkpoint = await files.checkpointById(id, { label: "Saved stroke" });
      const savingSession = required(
        (await files.listSessionsById(id)).find(
          (s) => s.app === "brush" && !s.implicit && s.endedAt === null,
        ),
        "scripts/native/shared-filesystem-gpu.test.ts:74",
      );
      expect(savingSession.writes).toBeGreaterThan(0);
      expect(checkpoint?.session).toBe(savingSession.sid);
      await apps.quitApp("brush");
      await apps.openApp("brush", path);
      const reopened = required(
        getWindowInstance(
          required(apps.appWindows("brush")[0], "scripts/native/shared-filesystem-gpu.test.ts:81"),
          brushWindowInstanceKey,
        ),
        "scripts/native/shared-filesystem-gpu.test.ts:81",
      );
      await required(reopened.driver, "scripts/native/shared-filesystem-gpu.test.ts:82").ready;
      expect(
        await required(
          reopened.driver,
          "scripts/native/shared-filesystem-gpu.test.ts:83",
        ).snapshot(),
      ).toBe(body);
      expect(
        (await files.listSessionsById(id)).filter((s) => s.app === "brush" && !s.implicit),
      ).toHaveLength(2);
      docs.showDocumentHistory(
        required(apps.appWindows("brush")[0], "scripts/native/shared-filesystem-gpu.test.ts:87"),
      );
      // The public History action lazy-loads the shared view.
      await Bun.sleep(800);
      const owner = required(
        apps.appWindows("brush")[0],
        "scripts/native/shared-filesystem-gpu.test.ts:90",
      );
      const tool = required(
        apps.appWindows("brush").find((w) => w !== owner),
        "scripts/native/shared-filesystem-gpu.test.ts:91",
      );
      expect(tool).toBeDefined();
      desktop.owner.windows.bringToFront(owner);
      expect(
        required(tool.authoredGeometry().zIndex, "scripts/native/shared-filesystem-gpu.test.ts:94"),
      ).toBeGreaterThan(
        required(
          owner.authoredGeometry().zIndex,
          "scripts/native/shared-filesystem-gpu.test.ts:94",
        ),
      );
      const windows = await import("../../sdk/system/windows.ts");
      windows.hideSingleWindow(owner);
      await Bun.sleep(600);
      expect(tool.isSuspended()).toBe(true);
      windows.showSingleWindow(owner);
      await Bun.sleep(600);
      expect(tool.isSuspended()).toBe(false);
      docs.showDocumentHistory(owner);
      await Bun.sleep(100);
      expect(apps.appWindows("brush")).toHaveLength(2);
      desktop.renderer.host.drawNow();
      if (process.env.YORE_FILES_SCREENSHOT)
        await Bun.write(process.env.YORE_FILES_SCREENSHOT, desktop.renderer.screenshot());
      await apps.quitApp("brush");
    } finally {
      await desktop.dispose();
      await desktop.closed;
    }
    expect(desktop.renderer.native.resources).toBe(0);
    const child = Bun.spawn(
      [
        process.execPath,
        "--eval",
        `
 const {createNativeSqliteUserFs}=await import(${JSON.stringify(import.meta.resolve("../../sdk/system/files/internal/backends/native-sqlite-user-fs.ts"))});
 const fs=createNativeSqliteUserFs({rootDirectory:${JSON.stringify(profile)}});
 try {await fs.init();const rec=await fs.readById(${JSON.stringify(id)});const sessions=await fs.listSessionsById(rec.id);const body='data:image/png;base64,'+Buffer.from(await rec.blob.arrayBuffer()).toString('base64');console.log(JSON.stringify({body,ended:sessions.filter(s=>s.app==="brush" && !s.implicit).every(s=>s.endedAt!==null)}));}finally{await fs.dispose();}
 `,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const [code, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(JSON.parse(out)).toEqual({ body, ended: true });
    await rm(root, { recursive: true });
  },
  30000,
);
