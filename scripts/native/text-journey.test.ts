import type { strict as strictAssert } from "node:assert";
import type { MenuItem } from "../../sdk/gui/internal/menu-engine.ts";
import type { WidgetId } from "../../sdk/platform/renderer/types.ts";
import { z } from "zod";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { sourceRows } from "../../sdk/gui/internal/menu-tree.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { expect, test, mock } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpuTest = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

if (process.argv[3] === "edit" || process.argv[3] === "reopen") {
  const assert: typeof strictAssert = (await import("node:assert")).strict;
  const { startNativeDesktop, createNativeStorage } = await import("./desktop.ts");
  const files = await import("../../sdk/system/files.ts");
  const profile = required(process.argv[2], "scripts/native/text-journey.test.ts:13");
  const storage = createNativeStorage(profile);
  storage.local.set("yore.welcome.disabled", "1");
  storage.local.set("yore.saver.disabled", "1");
  storage.dispose();
  const received: number[] = [];
  const desktop = await startNativeDesktop({
    library: required(library, "scripts/native/text-journey.test.ts:20"),
    profile,
    bootUser: "Native Text Verification",
    trace: (event) => {
      if (event.kind === "input-received" && typeof event.event === "number")
        received.push(event.event);
    },
  });
  let path = "/Home/Documents/Native Text.txt";
  const original = "Native Text\r\n\tDocument identity survives.\r\n";
  try {
    await desktop.ready;
    if (process.argv[3] === "edit") {
      const initial = await files.write(path, { type: "txt", creator: "text", body: original });
      await Bun.write(join(profile, "text-identity.json"), JSON.stringify({ id: initial.id }));
    }
    const expected = z
      .object({ id: z.string(), path: z.string().optional() })
      .parse(await Bun.file(join(profile, "text-identity.json")).json());
    path = expected.path ?? path;
    const actualFiles = { ...files };
    const readFailure = new Error("native Text test: storage read failed");
    const statFailure = new Error("native Text test: storage stat failed");
    const saveFailure = new Error("native Text test: storage write failed");
    let failRead = false;
    let failStat = false;
    let failSave = false;
    await mock.module("../../sdk/system/files.ts", () => ({
      ...actualFiles,
      stat: (...args: Parameters<typeof files.stat>) =>
        failStat && args[0] === path ? Promise.reject(statFailure) : actualFiles.stat(...args),
      readById: (...args: Parameters<typeof files.readById>) =>
        failRead && args[0] === expected.id
          ? Promise.reject(readFailure)
          : actualFiles.readById(...args),
      writeById: (...args: Parameters<typeof files.writeById>) =>
        failSave ? Promise.reject(saveFailure) : actualFiles.writeById(...args),
    }));
    if (process.argv[3] === "edit") {
      for (const failure of [statFailure, readFailure]) {
        failStat = failure === statFailure;
        failRead = failure === readFailure;
        await assert.rejects(
          desktop.owner.runtime.openApp("text", path),
          (error) => error === failure,
        );
        assert.equal(desktop.owner.windows.windows().filter((w) => w.app() === "text").length, 0);
        assert.equal((await actualFiles.read(path)).body, original);
      }
      failStat = failRead = false;
    }
    await desktop.owner.runtime.openApp("text", path);
    const win = desktop.owner.windows.windows().find((w) => w.app() === "text");
    assert.ok(win);
    await widgetKernel(win).whenReady();
    await Bun.sleep(400);
    const tree = desktop.renderer.host.renderer.tree(windowSystem(win).frameId());
    const nodes = [tree.scene.get(tree.scene.rootId)];
    for (let i = 0; i < nodes.length; i++)
      nodes.push(
        ...required(nodes[i], "scripts/native/text-journey.test.ts:76").children.map((id) =>
          tree.scene.get(id),
        ),
      );
    const editor = nodes.find((n) => n.kind === "code-editor");
    assert.ok(editor);
    desktop.renderer.host.renderer.command(tree, {
      type: "code-editor",
      id: editor.id,
      action: { type: "focus" },
    });
    desktop.renderer.host.drawNow();
    const input = desktop.renderer.host.renderer;
    if (process.argv[3] === "edit") {
      assert.equal(input.textInput({ type: "select", anchor: 0, focus: 6 }), true);
      if (process.env.YORE_TEXT_EVENT_PROBE) {
        // These events cross SDL and the desktop input router. They are not
        // evidence of physical keyboard input or a macOS IME candidate session.
        const { dlopen, FFIType, ptr } = await import("bun:ffi");
        const { ensureNativeProbesDylib } = await import("./rust-probes.ts");
        const probePath =
          process.env.YORE_TEXT_EVENT_PROBE === "1"
            ? ensureNativeProbesDylib()
            : process.env.YORE_TEXT_EVENT_PROBE;
        const probe = dlopen(probePath, {
          yore_test_text: {
            args: [FFIType.bool, FFIType.ptr, FFIType.i32, FFIType.i32],
            returns: FFIType.bool,
          },
          yore_test_shortcut: { args: [FFIType.i32, FFIType.bool], returns: FFIType.bool },
          yore_test_focus: { args: [FFIType.bool], returns: FFIType.bool },
          yore_test_release_text: { args: [], returns: FFIType.void },
        });
        const until = async (label: string, condition: () => boolean) => {
          const deadline = performance.now() + 2000;
          while (!condition() && performance.now() < deadline) await Bun.sleep(10);
          assert.ok(
            condition(),
            JSON.stringify({
              label,
              received,
              target: input.editingTarget(),
              doc: tree.scene.get(editor.id).state.content.codeEditor?.document,
            }),
          );
        };
        const queueText = (composing: boolean, text: string) => {
          const bytes = Buffer.from(text + "\0");
          assert.ok(probe.symbols.yore_test_text(composing, ptr(bytes), text.length, 0));
        };
        try {
          const initialGains = received.filter((kind) => kind === 11).length;
          assert.ok(probe.symbols.yore_test_focus(true));
          await until(
            "initial queued focus",
            () => received.filter((kind) => kind === 11).length > initialGains,
          );
          queueText(true, "preedit");
          await until("preedit", () => input.editingTarget()?.composing === true);
          assert.equal((await files.read(path)).body, original);
          queueText(false, "Edited");
          await until(
            "commit",
            () =>
              tree.scene.get(editor.id).state.content.codeEditor?.document ===
              original.replace("Native", "Edited"),
          );
          assert.ok(probe.symbols.yore_test_shortcut(122, false));
          await until(
            "undo",
            () => tree.scene.get(editor.id).state.content.codeEditor?.document === original,
          );
          assert.ok(probe.symbols.yore_test_shortcut(122, true));
          await until(
            "redo",
            () =>
              tree.scene.get(editor.id).state.content.codeEditor?.document ===
              original.replace("Native", "Edited"),
          );
          queueText(true, "cancelled");
          await until("second preedit", () => input.editingTarget()?.composing === true);
          const commits = received.filter((kind) => kind === 8).length;
          assert.ok(probe.symbols.yore_test_focus(false));
          queueText(false, "late commit");
          await until(
            "blur and stale commit",
            () => received.filter((kind) => kind === 8).length > commits,
          );
          assert.equal(input.editingTarget()?.composing ?? false, false);
          assert.equal(
            tree.scene.get(editor.id).state.content.codeEditor?.document,
            original.replace("Native", "Edited"),
          );
          const gains = received.filter((kind) => kind === 11).length;
          assert.ok(probe.symbols.yore_test_focus(true));
          await until(
            "focus regained",
            () => received.filter((kind) => kind === 11).length > gains,
          );
        } finally {
          probe.symbols.yore_test_release_text();
          probe.close();
        }
      } else {
        input.textInput({ type: "preedit", text: "preedit", start: 7, length: 0 });
        assert.equal((await files.read(path)).body, original);
        input.textInput({ type: "text", text: "Edited" });
        input.textInput({ type: "command", action: { type: "undo" } });
        input.textInput({ type: "command", action: { type: "redo" } });
      }
      // Reopening the same inode must retain its unsaved buffer, even when a
      // fresh content read would fail.
      failRead = true;
      await desktop.owner.runtime.openApp("text", path);
      assert.equal(desktop.owner.windows.windows().filter((w) => w.app() === "text").length, 1);
      assert.equal(
        tree.scene.get(editor.id).state.content.codeEditor?.document,
        original.replace("Native", "Edited"),
      );
      failRead = false;
      failSave = true;
      await assert.rejects(desktop.owner.windows.close(win), (error) => error === saveFailure);
      assert.ok(desktop.owner.windows.windows().includes(win));
      assert.equal((await files.read(path)).body, original);
      failSave = false;
      const originalPath = path;
      const renamedPath = "/Home/Documents/Renamed Text.wren";
      const renamed = await files.rename(path, renamedPath);
      assert.equal(renamed.id, expected.id);
      assert.equal(await files.stat(originalPath), null);
      path = renamedPath;
      const languageDeadline = performance.now() + 2000;
      while (tree.scene.get(editor.id).state.content.codeEditor?.language !== "wren") {
        if (performance.now() > languageDeadline)
          throw new Error("Text did not follow extension rename");
        await Bun.sleep(10);
      }
      assert.equal(win.label(), "Renamed Text.wren");
      assert.equal(
        tree.scene.get(editor.id).state.content.codeEditor?.document,
        original.replace("Native", "Edited"),
      );
      const folder = "/Home/Documents/Text Journey";
      await files.mkdir(folder);
      const movedPath = folder + "/Renamed Text.wren";
      assert.equal((await files.move(path, movedPath)).id, expected.id);
      assert.equal(await files.stat(path), null);
      path = movedPath;
      const { currentPath } = await import("../../sdk/system/documents.ts");
      assert.equal(await currentPath(win), path);
      const renamedFolder = "/Home/Documents/Renamed Journey";
      await files.rename(folder, renamedFolder);
      path = renamedFolder + "/Renamed Text.wren";
      assert.equal(await currentPath(win), path);
      assert.equal((await files.stat(path))?.id, expected.id);
      await desktop.owner.runtime.openApp("text", path);
      assert.equal(desktop.owner.windows.windows().filter((w) => w.app() === "text").length, 1);
      assert.equal(
        tree.scene.get(editor.id).state.content.codeEditor?.document,
        original.replace("Native", "Edited"),
      );
      await Bun.write(
        join(profile, "text-identity.json"),
        JSON.stringify({ id: expected.id, path }),
      );
      const { titleMenuItems } = await import("./text-document-menu-test.ts");
      const exportMenu = (await titleMenuItems(win)).find(
        (item) => "label" in item && item.label === "Export",
      );
      assert.ok(exportMenu && "items" in exportMenu && Array.isArray(exportMenu.items));
      for (const [label, extension] of [
        ["Markdown", "md"],
        ["PDF", "pdf"],
      ]) {
        const item: MenuItem | undefined = (await sourceRows(exportMenu.items)).find(
          (item) => "label" in item && item.label === label,
        );
        assert.ok(item && "action" in item && item.action);
        const pending = Promise.resolve(item.action());
        const deadline = performance.now() + 3000;
        let picker;
        while (
          !(picker = desktop.owner.windows
            .windows()
            .find((candidate) => candidate.label() === `Export as ${String(label)}`))
        ) {
          assert.ok(performance.now() < deadline, "Export picker did not appear");
          await Bun.sleep(10);
        }
        await widgetKernel(picker).whenReady();
        await Bun.sleep(500);
        const pickerTree = input.tree(windowSystem(picker).frameId());
        let button: WidgetId | undefined;
        pickerTree.scene.walk((node) => {
          if (node.kind === "button" && node.state.content.text === "Export") button = node.id;
        });
        assert.notEqual(button, undefined, "Export picker must expose its commit button");
        const rect = pickerTree.visualRect(
          required(button, "scripts/native/text-journey.test.ts:263"),
        );
        const root = desktop.renderer.host.inputRoots
          .snapshot()
          .roots.find((root) => root.rootId === windowSystem(picker).frameId());
        assert.ok(root);
        // Programmatic native pointer samples, not physical HID acceptance.
        for (const type of ["down", "up"] as const)
          root.pointer({
            type,
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
            pointerId: 62,
            button: 0,
            buttons: type === "down" ? 1 : 0,
          });
        await pending;
        const exported = `${renamedFolder}/Renamed Text.${String(extension)}`;
        const blob = await files.readBlob(exported);
        const output = await blob.text();
        if (extension === "md") assert.equal(output, original.replace("Native", "Edited"));
        else {
          assert.ok(output.startsWith("%PDF-"));
          assert.ok(output.includes("Edited Text"), "PDF must contain the live edited text");
          assert.ok(output.trimEnd().endsWith("%%EOF"));
        }
        assert.equal((await files.stat(path))?.id, expected.id);
        assert.equal(
          tree.scene.get(editor.id).state.content.codeEditor?.document,
          original.replace("Native", "Edited"),
        );
      }
    }
    await Bun.sleep(50);
    desktop.renderer.window.poll();
    if (process.env.YORE_TEXT_JOURNEY_SCREENSHOT) {
      // Reopening a cached window can start its presentation transition.
      // Capture the settled frame, not the intentional intermediate opacity.
      await Bun.sleep(400);
      await Bun.write(
        `${process.env.YORE_TEXT_JOURNEY_SCREENSHOT}.${process.argv[3]}.png`,
        desktop.renderer.screenshot(),
      );
    }
    const { titleMenuItems } = await import("./text-document-menu-test.ts");
    const exportMenu = (await titleMenuItems(win)).find(
      (item) => "label" in item && item.label === "Export",
    );
    assert.ok(exportMenu && "items" in exportMenu && Array.isArray(exportMenu.items));
    const markdown = (await sourceRows(exportMenu.items)).find(
      (item) => "label" in item && item.label === "Markdown",
    );
    assert.ok(markdown && "action" in markdown && markdown.action);
    const pendingExport = Promise.resolve(markdown.action());
    const deadline = performance.now() + 3000;
    while (
      !desktop.owner.windows
        .windows()
        .some((candidate) => candidate.label() === "Export as Markdown")
    ) {
      assert.ok(performance.now() < deadline, "Export picker did not appear before quit");
      await Bun.sleep(10);
    }
    await widgetKernel(
      required(
        desktop.owner.windows
          .windows()
          .find((candidate) => candidate.label() === "Export as Markdown"),
        "scripts/native/text-journey.test.ts:323",
      ),
    ).whenReady();
    await desktop.owner.runtime.quitApp("text");
    assert.equal(
      desktop.owner.windows
        .windows()
        .some((candidate) => candidate.label() === "Export as Markdown"),
      false,
      "Closing the source document must retire its export picker",
    );
    await pendingExport;
    const saved = await files.read(path);
    assert.equal(saved.id, expected.id);
    assert.equal(saved.body, original.replace("Native", "Edited"));
    if (process.argv[3] === "reopen") {
      const folder = path.slice(0, path.lastIndexOf("/"));
      assert.equal(
        await (await files.readBlob(`${folder}/Renamed Text.md`)).text(),
        original.replace("Native", "Edited"),
      );
      const pdf = await (await files.readBlob(`${folder}/Renamed Text.pdf`)).text();
      assert.ok(pdf.startsWith("%PDF-") && pdf.includes("Edited Text"));
      assert.ok(pdf.trimEnd().endsWith("%%EOF"));
    }
    assert.equal(input.textInput({ type: "text", text: "late" }), false);
  } finally {
    await desktop.dispose();
  }
  assert.equal(desktop.renderer.native.resources, 0);
  console.log(
    JSON.stringify({ phase: process.argv[3], resources: desktop.renderer.native.resources }),
  );
} else {
  gpuTest(
    "Text edits, follows rename and move, awaits save, and reopens the same inode in a fresh native process",
    async () => {
      const profile = await mkdtemp(join(tmpdir(), "yore-native-text-journey-"));
      try {
        for (const phase of ["edit", "reopen"]) {
          const child = Bun.spawn([process.execPath, import.meta.path, profile, phase], {
            env: process.env,
            stdout: "pipe",
            stderr: "pipe",
          });
          const [status, stdout, stderr] = await Promise.all([
            child.exited,
            new Response(child.stdout).text(),
            new Response(child.stderr).text(),
          ]);
          expect({ status, stderr: status ? stderr : "", stdout: status ? stdout : "" }).toEqual({
            status: 0,
            stderr: "",
            stdout: "",
          });
          expect(stdout).toContain('"resources":0');
        }
      } finally {
        await rm(profile, { recursive: true, force: true });
      }
    },
    30_000,
  );
}
