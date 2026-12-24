import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";

test("an app's tray producer reaches the shared desktop and its real runtime owns cleanup", () => {
  // Public services belong to one desktop JS process. Other tests intentionally
  // bind a tray-only fixture; this launches a fresh desktop without replacing it.
  const result = spawnSync(
    process.execPath,
    [
      "--eval",
      `
    import assert from "node:assert/strict";
    import { mkdtemp, rm } from "node:fs/promises";
    import { tmpdir } from "node:os";
    import { join } from "node:path";
    import { recordingEnvironment } from "./sdk/gui/test-environment.ts";
    import { bindTestStorage } from "./sdk/platform/storage-test-fixture.ts";
    import { createNativeVfs } from "./sdk/system/apps/internal/native-app-vfs.ts";
    import { applicationVfs } from "./sdk/system/files/internal/vfs-instance.ts";
    import { DesktopWindowSystem } from "./sdk/system/windows/internal/desktop-window-system.ts";
    import { createDesktopAppRuntime } from "./sdk/system/apps/internal/desktop-runtime-composition.ts";
    import { createSemanticWindowMounts, environmentDesktopWindowComposition } from "./sdk/system/windows/internal/semantic-window-mounts.ts";
    import { bindAppRuntime, listRunningProcesses } from "./sdk/system/apps.ts";
    import { has } from "./sdk/system/tray.ts";
    import { trayIcons } from "./sdk/system/tray/internal/model.ts";
    import { add as addTray, remove as removeTray, update as updateTray, onClick as onTrayClick } from "./sdk/system/tray.ts";
    // A native app's tray producer, as one is written (Mail's was, before
    // Mail became a Wrench app): one icon per instance, an unread label. The
    // id must be an app in APP_TABLE; Linux is one that stays native.
    const createTray = ({ onClick }) => {
      let installed = false;
      let count = 0;
      const paint = () => updateTray("linux", { attention: count > 0, label: count > 0 ? "Linux — " + count + " unread" : "Linux" });
      return {
        ensure() { if (installed) return; installed = true; addTray({ id: "linux", label: "Linux", icon: "px-linux" }); onTrayClick("linux", onClick); paint(); },
        updateUnread(n) { count = n; if (installed) paint(); },
        dispose() { if (!installed) return; installed = false; removeTray("linux"); },
      };
    };
    import { APP_TABLE } from "./shell/app-table.ts";
    import { desktopSessionFixture } from "./shell/desktop-session-fixture.test.ts";

    // The clock reads its settings, as on every desktop.
    bindTestStorage(new Map());
    const host = recordingEnvironment(1024, false);
    const directory = await mkdtemp(join(tmpdir(), "yore-tray-desktop-"));
    const vfs = createNativeVfs({ rootDirectory: directory, catalog: APP_TABLE });
    await vfs.init();
    const roots = [];
    const mount = host.environment.mount.bind(host.environment);
    host.environment.mount = (root, options) => { roots.push(root); return mount(root, options); };
    const windows = new DesktopWindowSystem(host.scheduler, {
      windowsChanged() {}, windowOpened() {}, windowClosing() {}, windowClosed() {},
    });
    const mounts = createSemanticWindowMounts(environmentDesktopWindowComposition(host.environment), windows, (error) => { throw error; });
    const runtime = createDesktopAppRuntime({
      catalog: APP_TABLE,
      events: { processesChanged() {}, servicesChanged() {}, onWindowClosed: () => () => {} },
      scheduling: { setTimeout, clearTimeout, setInterval, clearInterval, scheduleFrame: () => () => {} },
      windows: { showHideMilliseconds: 0, close: async () => true },
      vfs: applicationVfs(vfs),
      appContext: { assets: host.environment.services.assets, openHttp: async () => ({ disposition: "unavailable", reason: "web-content-unavailable" }) },
      appWindows: { mounts, windowSystem: windows, show: (win) => windows.show(win), hide: (win) => windows.hide(win), close: (win) => windows.close(win), onBeforeClose: () => () => {} },
      loadDevelopmentHost: async () => { throw Error("No development host"); },
    });
    const unbind = bindAppRuntime(runtime);
    const desktop = desktopSessionFixture({ environment: host.environment, runtime, windows, vfs: applicationVfs(vfs) });
    let clicks = 0;
    let producer = createTray({ onClick: () => { clicks++; } });
    const nodes = (root) => [root, ...root.childNodes.flatMap(nodes)];
    const find = (id) => roots.flatMap(nodes).find((node) => node.state.content.elementId === id);
    try {
      producer.ensure(); producer.ensure();
      const tray = find("yore-tray");
      assert.ok(tray);
      assert.equal(tray.childNodes.length, 1);
      assert.equal(tray.childNodes[0].state.semantics.label, "Linux");
      assert.equal(listRunningProcesses().find((app) => app.id === "linux").hasTray, true);
      producer.updateUnread(3);
      assert.equal(tray.childNodes[0].state.semantics.label, "Linux — 3 unread");
      assert.equal(trayIcons.get()[0].spec.get().attention, true);
      const icon = tray.childNodes[0];
      const tree = host.renderer.mounts.find((tree) => tree.root.id === roots.find((root) => nodes(root).includes(icon)).id);
      host.renderer.emit({ type: "press", id: icon.id, button: 0, clientX: 10, clientY: 10,
        clickCount: 1, bounds: { left: 0, top: 0, right: 18, bottom: 18, width: 18, height: 18 },
        modifiers: { shift: false, ctrl: false, alt: false, meta: false } }, tree);
      assert.equal(clicks, 1);
      await runtime.maybeQuit("linux");
      assert.equal(has("linux"), true); // Tray keeps the actual process alive.
      await runtime.killApp("linux");
      assert.equal(has("linux"), false); // Runtime sweep calls the same model's exact token.
      host.scheduler.advance(180);
      assert.equal(tray.childNodes.length, 0);
      producer.dispose();
      producer = createTray({ onClick: () => { clicks++; } });
      producer.ensure();
      assert.equal(tray.childNodes.length, 1);
      desktop.finishBootstrap();
      host.scheduler.advance(16);
      desktop.dispose(); // Pending second bootstrap frame is owned by this session.
      await runtime.dispose();
      assert.equal(has("linux"), false);
      assert.deepEqual(trayIcons.get(), []);
      assert.deepEqual(listRunningProcesses(), []);
      unbind();
      assert.throws(() => listRunningProcesses(), /has not been composed/);
    } finally {
      producer.dispose(); desktop.dispose();
      await runtime.dispose(); unbind();
      mounts.dispose(); windows.dispose(); host.environment.dispose();
      await vfs.dispose(); await rm(directory, { recursive: true, force: true });
    }
  `,
    ],
    { cwd: new URL("..", import.meta.url), encoding: "utf8", timeout: 15000 },
  );
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
});
