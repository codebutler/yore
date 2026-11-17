import { z } from "zod";
import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = process.env.YORE_SKIA_GPU_TESTS === "1";

if (process.argv[3] === "draw" || process.argv[3] === "reopen") {
  const { strict: assert } = await import("node:assert");
  const { startNativeDesktop, createNativeStorage } = await import("./desktop.ts");
  const { DesktopInputRouter } =
    await import("../../sdk/system/windows/internal/desktop-input-router.ts");
  const { Box, Button } = await import("../../sdk/gui/toolkit.ts");
  const { VideoPlayer } = await import("../../sdk/gui/content.ts");
  const { customDialog } = await import("../../sdk/system/dialog.ts");
  const { getAwareness } = await import("../../sdk/system/awareness.ts");
  const { closeWindowPresentation } =
    await import("../../sdk/system/windows/internal/window-presentation-state.ts");
  const files = await import("../../sdk/system/files.ts");
  const { getWindowInstance } =
    await import("../../sdk/system/windows/internal/window-instance.ts");
  const { brushWindowInstanceKey } = await import("../../apps/brush/brush-window.ts");
  const profile = required(
    process.argv[2],
    "scripts/native/desktop-window-presentation.test.ts:24",
  );
  const phase = required(process.argv[3], "scripts/native/desktop-window-presentation.test.ts:25");
  const storage = createNativeStorage(profile);
  storage.local.set("yore.welcome.disabled", "1");
  storage.local.set("yore.saver.disabled", "1");
  storage.dispose();
  const desktop = await startNativeDesktop({
    library: required(library, "scripts/native/desktop-window-presentation.test.ts:31"),
    profile,
    bootUser: "Presentation Test",
  });
  desktop.closed.catch((error: unknown) => {
    console.error("NATIVE HOST FAILURE", error);
  });
  await desktop.ready;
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
    // Explicit test draws obey the same bounded drawable admission as the
    // native input pump; an animation can already have two frames in flight.
    while (desktop.renderer.window.poll().inFlight >= 2) await Bun.sleep(1);
    desktop.renderer.host.drawNow();
  };
  const path = "/Home/Documents/Native window test";
  const click = (x: number, y: number) => {
    for (const type of ["down", "up"] as const)
      router.pointer(
        {
          type,
          x,
          y,
          button: 0,
          buttons: type === "down" ? 1 : 0,
          pointerId: 1,
          pointerType: "mouse",
        },
        { current: () => true },
      );
  };
  try {
    if (phase === "draw") {
      const initial = await files.write(path, { type: "image", creator: "brush", body: "" });
      await desktop.owner.runtime.openApp("brush", path);
      const win = required(
        desktop.owner.windows.windows().find((w) => w.app() === "brush"),
        "scripts/native/desktop-window-presentation.test.ts:74",
      );
      assert.ok(win);
      const f = win.frame();
      for (const [type, dx, buttons] of [
        ["down", 0, 1],
        ["move", 40, 1],
        ["up", 40, 0],
      ] as const)
        router.pointer(
          {
            type,
            x: f.left + 150 + dx,
            y: f.top + 100,
            button: 0,
            buttons,
            pointerId: 1,
            pointerType: "mouse",
          },
          { current: () => true },
        );
      await desktop.owner.runtime.quitApp("brush");
      const saved = await files.read(path);
      assert.equal(saved.id, initial.id);
      assert.notEqual(saved.body, "");
      await Bun.write(
        join(profile, "expected.json"),
        JSON.stringify({ id: saved.id, body: saved.body }),
      );
    } else {
      const expected = z
        .object({ id: z.string(), body: z.string() })
        .parse(await Bun.file(join(profile, "expected.json")).json());
      const restored = await files.read(path);
      assert.equal(restored.id, expected.id);
      assert.equal(restored.body, expected.body);
      await desktop.owner.runtime.openApp("brush", path);
      const reopenedWindow = desktop.owner.windows.windows().find((w) => w.app() === "brush");
      assert.ok(reopenedWindow);
      const entry = getWindowInstance(reopenedWindow, brushWindowInstanceKey);
      assert.ok(entry?.driver);
      await entry.driver.ready;
      assert.equal(await entry.driver.snapshot(), restored.body);
      assert.ok(entry.baseSurface);
      const { data: pixels } = entry.baseSurface.readPixels();
      let black = 0;
      for (let i = 0; i < pixels.length; i += 4)
        if (pixels[i] === 0 && pixels[i + 1] === 0 && pixels[i + 2] === 0 && pixels[i + 3] === 255)
          black++;
      assert.ok(
        black >= 40,
        `expected the persisted pencil stroke, got ${String(black)} black pixels`,
      );
      let parentClicks = 0;
      const parent = await desktop.owner.windowMounts.mountWindow(
        {
          app: "probe",
          title: "Parent",
          width: 400,
          height: 250,
          body: new Button("Parent").onClick(() => {
            parentClicks++;
          }),
        },
        null,
      );
      desktop.owner.windows.show(parent);
      const dialog = customDialog({
        parent,
        body: new Box().text("Shared native sheet\nSecond line"),
      });
      // Wait for actual mount admission, rather than guessing a UI delay.
      for (
        let i = 0;
        i < 100 && !desktop.owner.windows.windows().some((w) => w.app() === "dialog");
        i++
      )
        await Bun.sleep(10);
      const sheet = required(
        desktop.owner.windows.windows().find((w) => w.app() === "dialog"),
        "scripts/native/desktop-window-presentation.test.ts:149",
      );
      assert.ok(sheet);
      await sheet.whenReady();
      await draw();
      assert.equal(desktop.owner.windows.inputWindow(parent), sheet);
      assert.deepEqual(desktop.owner.windows.modalityState(), {
        modalOpen: false,
        sheetOpen: true,
        modalPolicyCount: 0,
        sheetPolicyCount: 1,
      });
      assert.equal(getAwareness().modalOpen, false);
      if (process.env.YORE_WINDOW_SCREENSHOT)
        await Bun.write(
          `${process.env.YORE_WINDOW_SCREENSHOT}.sheet.png`,
          desktop.renderer.screenshot(),
        );
      const parentFrame = parent.frame();
      const tree = desktop.renderer.host.renderer.tree(sheet.frameId());
      const nodes = [tree.scene.get(tree.scene.rootId)];
      for (let i = 0; i < nodes.length; i++)
        nodes.push(
          ...required(
            nodes[i],
            "scripts/native/desktop-window-presentation.test.ts:170",
          ).children.map((id) => tree.scene.get(id)),
        );
      const button = nodes.find(
        (node) => node.kind === "button" && node.state.content.text === "OK",
      );
      assert.ok(button, "sheet has an OK control");
      const rect = tree.rect(button.id);
      click(rect.left + rect.width / 2, rect.top + rect.height / 2);
      assert.equal(await dialog.result(), true);
      assert.equal(sheet.lifecycle, "disposed");
      assert.equal(desktop.owner.windows.inputWindow(parent), parent);
      assert.equal(desktop.owner.windows.modalityState().sheetOpen, false);
      const dimDialog = customDialog({
        parent,
        body: new Box().text("Dismiss through the parent dim"),
      });
      for (
        let i = 0;
        i < 100 && !desktop.owner.windows.windows().some((w) => w.app() === "dialog");
        i++
      )
        await Bun.sleep(10);
      const dimSheet = required(
        desktop.owner.windows.windows().find((w) => w.app() === "dialog"),
        "scripts/native/desktop-window-presentation.test.ts:191",
      );
      assert.ok(dimSheet);
      await dimSheet.whenReady();
      await draw();
      click(parentFrame.left + 10, parentFrame.top + 200);
      assert.equal(await dimDialog.result(), false);
      assert.equal(parentClicks, 0);
      assert.equal(dimSheet.lifecycle, "disposed");
      assert.equal(desktop.owner.windows.inputWindow(parent), parent);
      parent.dispose();
      const modal = customDialog({ body: new Box().text("Screen modal") });
      for (
        let i = 0;
        i < 100 && !desktop.owner.windows.windows().some((w) => w.app() === "dialog");
        i++
      )
        await Bun.sleep(10);
      const modalWindow = required(
        desktop.owner.windows.windows().find((w) => w.app() === "dialog"),
        "scripts/native/desktop-window-presentation.test.ts:208",
      );
      assert.ok(modalWindow);
      await draw();
      const brush = required(
        desktop.owner.windows.windows().find((w) => w.app() === "brush"),
        "scripts/native/desktop-window-presentation.test.ts:211",
      );
      assert.equal(desktop.owner.windows.inputWindow(brush), modalWindow);
      assert.equal(desktop.owner.windows.modalityState().modalOpen, true);
      assert.equal(getAwareness().modalOpen, true);
      const modalSheet = await desktop.owner.windowMounts.mountWindow(
        {
          app: "dialog",
          title: "Modal sheet",
          sheet: modalWindow,
          width: 220,
          height: 100,
          body: new Box().text("Sheet on screen modal"),
        },
        null,
      );
      const nestedSheet = await desktop.owner.windowMounts.mountWindow(
        {
          app: "dialog",
          title: "Nested sheet",
          sheet: modalSheet,
          width: 180,
          height: 80,
          body: new Box().text("Nested sheet"),
        },
        null,
      );
      await draw();
      assert.equal(desktop.owner.windows.inputWindow(brush), nestedSheet);
      assert.equal(desktop.owner.windows.acceptsWindowInput(nestedSheet), true);
      assert.equal(
        modalSheet.authoredGeometry().zIndex,
        required(
          modalWindow.authoredGeometry().zIndex,
          "scripts/native/desktop-window-presentation.test.ts:242",
        ) + 2,
      );
      assert.equal(
        nestedSheet.authoredGeometry().zIndex,
        required(
          modalSheet.authoredGeometry().zIndex,
          "scripts/native/desktop-window-presentation.test.ts:246",
        ) + 2,
      );
      assert.deepEqual(desktop.owner.windows.modalityState(), {
        modalOpen: true,
        sheetOpen: true,
        modalPolicyCount: 1,
        sheetPolicyCount: 2,
      });
      await closeWindowPresentation(nestedSheet);
      assert.equal(nestedSheet.lifecycle, "disposed");
      assert.equal(desktop.owner.windows.inputWindow(brush), modalSheet);
      await closeWindowPresentation(modalSheet);
      assert.equal(modalSheet.lifecycle, "disposed");
      assert.equal(desktop.owner.windows.inputWindow(brush), modalWindow);
      assert.equal(desktop.owner.windows.modalityState().sheetOpen, false);
      click(5, 5);
      assert.equal(await modal.result(), false);
      assert.equal(modalWindow.lifecycle, "disposed");
      assert.equal(desktop.owner.windows.modalityState().modalOpen, false);
      assert.equal(getAwareness().modalOpen, false);
      const lead = await desktop.owner.windowMounts.mountWindow(
        {
          app: "probe",
          title: "Lead",
          group: "probe",
          groupLead: true,
          width: 240,
          height: 120,
          body: new Box().text("Group lead"),
        },
        null,
      );
      const member = await desktop.owner.windowMounts.mountWindow(
        {
          app: "probe",
          title: "Tools",
          group: "probe",
          dockTo: "Lead",
          dockSide: "bottom",
          width: 240,
          height: 80,
          body: new Box().text("Docked member"),
        },
        null,
      );
      const { reflowCluster } = await import("../../sdk/system/windows/internal/cluster.ts");
      reflowCluster("probe");
      assert.equal(member.frame().top, lead.frame().top + lead.frame().height);
      lead.setGeometry({ left: 400, top: 200 });
      reflowCluster("probe");
      assert.equal(member.frame().left, 400);
      assert.equal(member.frame().top, 320);
      desktop.owner.windows.show(lead);
      for (const [type, delta, buttons] of [
        ["down", 0, 1],
        ["move", 30, 1],
        ["up", 30, 0],
      ] as const)
        router.pointer(
          {
            type,
            x: 520 + delta,
            y: 210 + delta,
            button: 0,
            buttons,
            pointerId: 1,
            pointerType: "mouse",
          },
          { current: () => true },
        );
      assert.equal(lead.frame().left, 430);
      assert.equal(lead.frame().top, 230);
      assert.equal(member.frame().left, 430);
      assert.equal(member.frame().top, 350);
      for (const [type, dx, dy, buttons] of [
        ["down", 0, 0, 1],
        ["move", 200, 100, 1],
        ["up", 200, 100, 0],
      ] as const)
        router.pointer(
          {
            type,
            x: 550 + dx,
            y: 360 + dy,
            button: 0,
            buttons,
            pointerId: 1,
            pointerType: "mouse",
          },
          { current: () => true },
        );
      assert.equal(member.isGroupDetached(), true);
      reflowCluster("probe");
      assert.equal(member.frame().left, 630);
      assert.equal(member.frame().top, 450);
      assert.equal(lead.frame().left, 430);

      lead.dispose();
      member.dispose();
      // Keep refusal coverage on an unsupported capability: Sheet draws with
      // ordinary toolkit widgets and a WebView with Gecko, but video has no
      // Skia surface yet.
      await assert.rejects(
        desktop.owner.windowMounts.mountWindow(
          {
            app: "unsupported-probe",
            title: "Unsupported video",
            width: 240,
            height: 120,
            body: new VideoPlayer(),
          },
          null,
        ),
        /media-player-surface/,
      );
      assert.equal(
        desktop.owner.windows.windows().some((w) => w.app() === "unsupported-probe"),
        false,
      );
      if (process.env.YORE_WINDOW_SCREENSHOT)
        await Bun.write(process.env.YORE_WINDOW_SCREENSHOT, desktop.renderer.screenshot());
      await desktop.owner.runtime.quitApp("brush");

      // Status and scripting both use the same semantic window policy with no
      // browser frame peer in this host.
      const status = await import("../../shell/tray/yorenet-status.ts");
      const { closeWindow } = await import("../../sdk/system/windows.ts");
      const statusWindow = await status.openStatusWindow();
      assert.equal(status.isStatusVisible(), true);
      assert.equal(await closeWindow(statusWindow), true);
      assert.equal(status.isStatusRequested(), false);
      assert.equal(status.isStatusVisible(), false);
      assert.equal(await status.openStatusWindow(), statusWindow);
      assert.equal(status.isStatusVisible(), true);

      const { setPermission } = await import("../../sdk/system/scripting/internal/permissions.ts");
      const scriptedApps = await import("../../sdk/system/scripting/apps.ts");
      await setPermission("brush", "always");
      await desktop.owner.runtime.openApp("brush");
      const [scriptWindow] = await scriptedApps.windows("brush");
      assert.ok(scriptWindow);
      const width = required(
        scriptWindow.bounds[2],
        "scripts/native/desktop-window-presentation.test.ts:387",
      );
      await scriptWindow.setBounds([
        -1000,
        -1000,
        width,
        required(scriptWindow.bounds[3], "scripts/native/desktop-window-presentation.test.ts:388"),
      ]);
      assert.equal(scriptWindow.bounds[0], -width + 50);
      assert.equal(scriptWindow.bounds[1], 0);
      await status.openStatusWindow();
      assert.equal(desktop.owner.windows.activeWindow(), statusWindow);
      await scriptWindow.focus();
      assert.equal(desktop.owner.windows.activeWindow()?.app(), "brush");
      await desktop.owner.runtime.quitApp("brush");
      await closeWindow(statusWindow);
    }
  } catch (error) {
    console.error("NATIVE PRESENTATION FAILURE", error);
    throw error;
  } finally {
    router.dispose();
    await desktop.dispose();
    assert.equal(desktop.renderer.native.resources, 0);
  }
  console.log("WINDOW_PRESENTATION_OK", phase);
} else {
  test.skipIf(!library || !gpu)(
    "real native document save survives a fresh process; sheet pointer input and teardown share policy",
    async () => {
      const profile = await mkdtemp(join(tmpdir(), "yore-window-presentation-"));
      try {
        for (const phase of ["draw", "reopen"]) {
          const child = Bun.spawn([process.execPath, import.meta.path, profile, phase], {
            stdout: "pipe",
            stderr: "pipe",
          });
          const [exit, stdout, stderr] = await Promise.all([
            child.exited,
            new Response(child.stdout).text(),
            new Response(child.stderr).text(),
          ]);
          expect({ exit, errors: exit ? stderr : "" }).toEqual({ exit: 0, errors: "" });
          expect(stdout).toContain(`WINDOW_PRESENTATION_OK ${phase}`);
        }
      } finally {
        await rm(profile, { recursive: true, force: true });
      }
    },
    60_000,
  );
}
