import type { strict as strictAssert } from "node:assert";
import type { WidgetId } from "../../sdk/platform/renderer/types.ts";
import { z } from "zod";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { sourceRows } from "../../sdk/gui/internal/menu-tree.ts";
import { promiseFrom } from "../../sdk/std/promise.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpuTest = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;
const phases = ["create-draft", "restore-draft", "reopen-promoted", "open-dialog", "duplicate"];
const phase = process.argv[3];

if (phases.includes(phase)) {
  const assert: typeof strictAssert = (await import("node:assert")).strict;
  const { startNativeDesktop, createNativeStorage } = await import("./desktop.ts");
  const files = await import("../../sdk/system/files.ts");
  const { currentPath } = await import("../../sdk/system/documents.ts");
  const { titleMenuItems } = await import("./text-document-menu-test.ts");
  const { isWindowDocumentEdited, getWindowRevert, setWindowRevert } =
    await import("../../sdk/system/windows/internal/window-policy-state.ts");
  const profile = required(process.argv[2], "scripts/native/text-drafts.test.ts:19");
  const storage = createNativeStorage(profile);
  storage.local.set("yore.welcome.disabled", "1");
  storage.local.set("yore.saver.disabled", "1");
  if (process.env.YORE_TEXT_LIFECYCLE_DEBUG) storage.local.set("yore.text.lifecycleDebug", "1");
  if (process.env.YORE_TEXT_DRAFT_DEBUG) storage.local.set("yore.window.presentationDebug", "1");
  storage.dispose();
  const desktop = await startNativeDesktop({
    library: required(library, "scripts/native/text-drafts.test.ts:27"),
    profile,
    bootUser: "Native Draft Verification",
  });
  const body = "Draft work\r\n\tPreserved across processes.\r\n";
  const identityFile = join(profile, "draft-identity.json");
  try {
    await desktop.ready;
    const expected =
      phase === "create-draft"
        ? null
        : z.object({ id: z.string(), path: z.string() }).parse(await Bun.file(identityFile).json());
    await desktop.owner.runtime.openApp(
      "text",
      ...(phase === "reopen-promoted" || phase === "open-dialog" || phase === "duplicate"
        ? [required(expected, "Saved draft identity missing").path]
        : []),
    );
    const windows = desktop.owner.windows.windows().filter((win) => win.app() === "text");
    assert.equal(windows.length, 1);
    const win = required(windows[0], "scripts/native/text-drafts.test.ts:44");
    await widgetKernel(win).whenReady();
    const awaitDirty = async (expected: boolean) => {
      const deadline = performance.now() + 2000;
      while (isWindowDocumentEdited(win) !== expected) {
        if (performance.now() > deadline)
          throw new Error(`Draft dirty flag did not become ${String(expected)}`);
        await Bun.sleep(10);
      }
    };
    await Bun.sleep(400);
    const path = await currentPath(win);
    assert.ok(path);
    const entry = await files.stat(path);
    assert.ok(entry);
    const tree = desktop.renderer.host.renderer.tree(windowSystem(win).frameId());
    const nodes = [tree.scene.get(tree.scene.rootId)];
    for (let i = 0; i < nodes.length; i++)
      nodes.push(
        ...required(nodes[i], "scripts/native/text-drafts.test.ts:62").children.map((id) =>
          tree.scene.get(id),
        ),
      );
    const editor = nodes.find((node) => node.kind === "code-editor");
    assert.ok(editor);
    const input = desktop.renderer.host.renderer;
    const closeDraft = async (target: typeof win, choice: "Cancel" | "Delete") => {
      let settled = false;
      const pending = desktop.owner.windows.close(target).then(
        (value) => {
          settled = true;
          return { value };
        },
        (error: unknown) => {
          settled = true;
          return { error };
        },
      );
      const deadline = performance.now() + 2000;
      let dialog = desktop.owner.windows
        .windows()
        .find((candidate) => candidate.label() === "Delete Draft");
      while (!dialog) {
        assert.equal(settled, false, "draft close must await its confirmation dialog");
        if (performance.now() > deadline) throw new Error("Draft confirmation did not appear");
        await Bun.sleep(10);
        dialog = desktop.owner.windows
          .windows()
          .find((candidate) => candidate.label() === "Delete Draft");
      }
      await widgetKernel(dialog).whenReady();
      await Bun.sleep(300);
      const dialogTree = input.tree(windowSystem(dialog).frameId());
      let button: WidgetId | undefined;
      const labels: string[] = [];
      dialogTree.scene.walk((node) => {
        if (node.state.content.text) labels.push(node.state.content.text);
        if (node.kind === "button" && node.state.content.text === choice) button = node.id;
      });
      assert.ok(labels.includes("Delete this draft?"));
      assert.ok(labels.includes("Cancel"));
      assert.ok(labels.includes("Delete"));
      assert.notEqual(button, undefined);
      assert.equal(settled, false);
      if (process.env.YORE_TEXT_DRAFT_SCREENSHOT)
        await Bun.write(
          `${process.env.YORE_TEXT_DRAFT_SCREENSHOT}.${choice}.png`,
          desktop.renderer.screenshot(),
        );
      const rect = dialogTree.visualRect(
        required(button, "scripts/native/text-drafts.test.ts:109"),
      );
      const root = desktop.renderer.host.inputRoots
        .snapshot()
        .roots.find(
          (root) =>
            root.rootId ===
            windowSystem(required(dialog, "scripts/native/text-drafts.test.ts:112")).frameId(),
        );
      assert.ok(root);
      for (const type of ["down", "up"] as const)
        root.pointer({
          type,
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
          button: 0,
          buttons: type === "down" ? 1 : 0,
          pointerId: 51,
        });
      const result = await pending;
      if ("error" in result) throw result.error;
      assert.equal(result.value, choice === "Delete");
      assert.equal(desktop.owner.windows.windows().includes(dialog), false);
    };

    input.command(tree, { type: "code-editor", id: editor.id, action: { type: "focus" } });
    if (phase === "create-draft") {
      assert.ok(path.startsWith("/Home/Library/text/Drafts/"));
      assert.equal(isWindowDocumentEdited(win), false);
      assert.equal(input.textInput({ type: "text", text: body }), true);
      await awaitDirty(true);
      // Synthetic composition stays provisional across the save and shutdown.
      input.textInput({ type: "preedit", text: "not committed", start: 0, length: 13 });
      await Bun.sleep(500);
      assert.equal((await files.read(path)).body, body);
      await Bun.write(identityFile, JSON.stringify({ id: entry.id, path }));
    } else {
      assert.equal(entry.id, required(expected, "Saved draft identity missing").id);
      assert.equal(path, required(expected, "Saved draft identity missing").path);
      assert.equal(tree.scene.get(editor.id).state.content.codeEditor?.document, body);
      if (phase === "restore-draft") {
        assert.equal(isWindowDocumentEdited(win), true);
        await closeDraft(win, "Cancel");
        assert.equal(win.lifecycle, "mounted");
        assert.equal((await files.read(path)).body, body);
        assert.equal(
          (await files.stat(path))?.id,
          required(expected, "Saved draft identity missing").id,
        );
        assert.equal(tree.scene.get(editor.id).state.content.codeEditor?.document, body);
        const folder = "/Home/Documents/Text";
        const promoted = folder + "/Preserved draft.txt";
        const title = nodes.find((node) => node.kind === "window-title");
        assert.ok(title);
        const root = desktop.renderer.host.inputRoots
          .snapshot()
          .roots.find((root) => root.rootId === windowSystem(win).frameId());
        assert.ok(root);
        const bounds = tree.visualRect(title.id);
        const point = {
          x: bounds.left + bounds.width / 2,
          y: bounds.top + bounds.height / 2,
          pointerId: 41,
          button: 0,
        };
        // Synthetic pointer samples traverse native hit testing and click counting.
        for (let click = 0; click < 2; click++) {
          root.pointer({ type: "down", ...point, buttons: 1 });
          root.pointer({ type: "up", ...point, buttons: 0 });
          if (process.env.YORE_TEXT_DRAFT_DEBUG)
            console.log("[draft-click]", { click, title: title.id, point, last: tree.lastPress });
        }
        await Bun.sleep(100);
        assert.equal(input.textInput({ type: "text", text: "Preserved draft.txt" }), true);
        if (process.env.YORE_TEXT_DRAFT_SCREENSHOT) {
          await Bun.sleep(100);
          await Bun.write(process.env.YORE_TEXT_DRAFT_SCREENSHOT, desktop.renderer.screenshot());
        }
        desktop.renderer.keyboard.dispatch({
          kind: "down",
          key: "Enter",
          code: "Enter",
          keyCode: 13,
          location: 0,
          repeat: false,
          composing: false,
          shift: false,
          alt: false,
          ctrl: false,
          meta: false,
          inText: true,
          preventDefault() {},
          consume() {},
        });
        const promotedDeadline = performance.now() + 2000;
        while ((await currentPath(win)) !== promoted) {
          if (performance.now() > promotedDeadline)
            throw new Error("Title edit did not promote draft");
          await Bun.sleep(10);
        }
        assert.equal(
          (await files.stat(promoted))?.id,
          required(expected, "Saved draft identity missing").id,
        );
        assert.equal(await currentPath(win), promoted);
        await awaitDirty(false);
        await Bun.write(
          identityFile,
          JSON.stringify({
            id: required(expected, "Saved draft identity missing").id,
            path: promoted,
          }),
        );
        await desktop.owner.windows.close(win);
        assert.equal((await files.read(promoted)).body, body);
      } else if (phase === "open-dialog") {
        const pickedPath = "/Home/Library/text/Drafts/Picker target.txt";
        const pickedBody = "Opened through the native file picker.\r\n";
        await files.write(pickedPath, { type: "txt", creator: "text", body: pickedBody });
        const pickedEntry = await files.stat(pickedPath);
        assert.ok(pickedEntry);
        const open = (await titleMenuItems(win)).find(
          (item) => "label" in item && item.label === "Open…",
        );
        assert.ok(open && "action" in open && open.action);
        const pending = Promise.resolve(open.action());
        const deadline = performance.now() + 3000;
        let picker = desktop.owner.windows
          .windows()
          .find((candidate) => candidate.label() === "Open Text");
        while (!picker) {
          if (performance.now() > deadline) throw new Error("Open dialog did not appear");
          await Bun.sleep(10);
          picker = desktop.owner.windows
            .windows()
            .find((candidate) => candidate.label() === "Open Text");
        }
        await widgetKernel(picker).whenReady();
        await Bun.sleep(500);
        const pickerTree = input.tree(windowSystem(picker).frameId());
        let target: WidgetId | undefined;
        const labels: string[] = [];
        pickerTree.scene.walk((node) => {
          if (node.state.content.text) labels.push(node.state.content.text);
          if (node.state.content.text?.includes("Picker target")) target = node.id;
        });
        assert.notEqual(target, undefined, JSON.stringify(labels));
        if (process.env.YORE_TEXT_DRAFT_SCREENSHOT)
          await Bun.write(
            `${process.env.YORE_TEXT_DRAFT_SCREENSHOT}.open.png`,
            desktop.renderer.screenshot(),
          );
        const rect = pickerTree.visualRect(
          required(target, "scripts/native/text-drafts.test.ts:244"),
        );
        const root = desktop.renderer.host.inputRoots
          .snapshot()
          .roots.find(
            (root) =>
              root.rootId ===
              windowSystem(required(picker, "scripts/native/text-drafts.test.ts:247")).frameId(),
          );
        assert.ok(root);
        for (let click = 0; click < 2; click++)
          for (const type of ["down", "up"] as const)
            root.pointer({
              type,
              x: rect.left + rect.width / 2,
              y: rect.top + rect.height / 2,
              pointerId: 61,
              button: 0,
              buttons: type === "down" ? 1 : 0,
            });
        await pending;
        const opened = desktop.owner.windows
          .windows()
          .find((candidate) => windowSystem(candidate).instanceKey() === pickedEntry.id);
        assert.ok(opened, "Open must await the selected application document");
        await widgetKernel(opened).whenReady();
        assert.equal(await currentPath(opened), pickedPath);
        let openedBody: string | undefined;
        input.tree(windowSystem(opened).frameId()).scene.walk((node) => {
          if (node.kind === "code-editor") openedBody = node.state.content.codeEditor?.document;
        });
        assert.equal(openedBody, pickedBody);
        assert.equal((await files.read(pickedPath)).body, pickedBody);
        assert.equal(tree.scene.get(editor.id).state.content.codeEditor?.document, body);
        const recents = (await titleMenuItems(opened)).find(
          (item) => "label" in item && item.label === "Recents",
        );
        assert.ok(recents && "items" in recents && Array.isArray(recents.items));
        const recent = (await sourceRows(recents.items)).find(
          (item) => "label" in item && item.label === "Preserved draft.txt",
        );
        assert.ok(recent && "action" in recent && recent.action);
        input.command(tree, { type: "code-editor", id: editor.id, action: { type: "focus" } });
        input.textInput({ type: "select", anchor: 0, focus: 0 });
        assert.equal(input.textInput({ type: "text", text: "Pending recent edit" }), true);
        await recent.action();
        assert.equal(
          desktop.owner.windows
            .windows()
            .filter(
              (candidate) =>
                windowSystem(candidate).instanceKey() ===
                required(expected, "Saved draft identity missing").id,
            ).length,
          1,
        );
        assert.ok(desktop.owner.windows.windows().includes(win));
        assert.equal(
          tree.scene.get(editor.id).state.content.codeEditor?.document,
          "Pending recent edit" + body,
        );
        input.command(tree, { type: "code-editor", id: editor.id, action: { type: "undo" } });
        assert.equal(tree.scene.get(editor.id).state.content.codeEditor?.document, body);
        if (process.env.YORE_TEXT_LIFECYCLE_DEBUG)
          console.log("[text/draft-test] before quit", { pickedId: pickedEntry.id });
        await desktop.owner.runtime.quitApp("text");
        if (process.env.YORE_TEXT_LIFECYCLE_DEBUG)
          console.log("[text/draft-test] after quit", {
            windows: desktop.owner.windows.windows().map((win) => ({
              app: win.app(),
              id: windowSystem(win).instanceKey(),
              closed: win.isClosed(),
            })),
          });
        await files.remove(pickedPath);
        if (process.env.YORE_TEXT_LIFECYCLE_DEBUG)
          console.log("[text/draft-test] removed", pickedEntry.id);
      } else if (phase === "duplicate") {
        const duplicate = (await titleMenuItems(win)).find(
          (item) => "label" in item && item.label === "Duplicate",
        );
        assert.ok(duplicate && "action" in duplicate && duplicate.action);
        const revert = getWindowRevert(win);
        assert.ok(revert?.flush);
        const failedSave = new Error("duplicate save failed");
        const draftsBefore = await files.list("/Home/Library/text/Drafts");
        setWindowRevert(win, {
          ...revert,
          flush: () => {
            return promiseFrom(() => {
              throw failedSave;
            });
          },
        });
        try {
          await assert.rejects(
            Promise.resolve().then(() => {
              return required(
                duplicate.action,
                "scripts/native/text-drafts.test.ts: action handler",
              ).call(duplicate);
            }),
            (error) => error === failedSave,
          );
        } finally {
          setWindowRevert(win, revert);
        }
        assert.deepEqual(await files.list("/Home/Library/text/Drafts"), draftsBefore);
        assert.equal(
          desktop.owner.windows.windows().filter((candidate) => candidate.app() === "text").length,
          1,
        );
        const latest = body + "Latest unsaved edit";
        input.textInput({ type: "select", anchor: body.length, focus: body.length });
        assert.equal(input.textInput({ type: "text", text: "Latest unsaved edit" }), true);
        // Invoke the same menu action before Text's debounce persists the edit.
        await duplicate.action();
        const copies = desktop.owner.windows
          .windows()
          .filter((candidate) => candidate.app() === "text" && candidate !== win);
        assert.equal(copies.length, 1);
        const copy = required(copies[0], "scripts/native/text-drafts.test.ts:347");
        await widgetKernel(copy).whenReady();
        const copyPath = await currentPath(copy);
        assert.ok(copyPath && copyPath.startsWith("/Home/Library/text/Drafts/"));
        const copied = await files.read(copyPath);
        assert.notEqual(copied.id, required(expected, "Saved draft identity missing").id);
        assert.equal(copied.body, latest);
        const copyTree = input.tree(windowSystem(copy).frameId());
        let copyDocument: string | undefined;
        copyTree.scene.walk((node) => {
          if (node.kind === "code-editor") copyDocument = node.state.content.codeEditor?.document;
        });
        assert.equal(copyDocument, latest);
        if (process.env.YORE_TEXT_DRAFT_SCREENSHOT) {
          // Capture after the duplicate window finishes its opening effect.
          await Bun.sleep(800);
          await Bun.write(
            `${process.env.YORE_TEXT_DRAFT_SCREENSHOT}.duplicate.png`,
            desktop.renderer.screenshot(),
          );
        }
        assert.equal(
          (await files.stat(path))?.id,
          required(expected, "Saved draft identity missing").id,
        );
        assert.equal((await files.read(path)).body, latest);
        assert.equal(tree.scene.get(editor.id).state.content.codeEditor?.document, latest);
      } else {
        assert.equal(isWindowDocumentEdited(win), false);
        await desktop.owner.runtime.quitApp("text");
        assert.equal((await files.read(path)).body, body);
        await desktop.owner.runtime.openApp("text");
        const draft = desktop.owner.windows
          .windows()
          .find((candidate) => candidate.app() === "text");
        assert.ok(draft);
        await widgetKernel(draft).whenReady();
        await Bun.sleep(400);
        const draftPath = await currentPath(draft);
        assert.ok(draftPath && draftPath.startsWith("/Home/Library/text/Drafts/"));
        const draftTree = input.tree(windowSystem(draft).frameId());
        let draftEditor: WidgetId | undefined;
        draftTree.scene.walk((node) => {
          if (node.kind === "code-editor") draftEditor = node.id;
        });
        assert.notEqual(draftEditor, undefined);
        input.command(draftTree, {
          type: "code-editor",
          id: required(draftEditor, "scripts/native/text-drafts.test.ts:392"),
          action: { type: "focus" },
        });
        assert.equal(input.textInput({ type: "text", text: "Disposable draft" }), true);
        await Bun.sleep(20);
        assert.equal(isWindowDocumentEdited(draft), true);
        await closeDraft(draft, "Delete");
        assert.equal(await files.stat(draftPath), null);
        assert.equal(draft.lifecycle, "disposed");
        assert.equal((await files.read(path)).body, body);
      }
    }
  } finally {
    await desktop.dispose();
  }
  assert.equal(desktop.renderer.native.resources, 0);
  console.log(JSON.stringify({ phase, resources: 0 }));
} else {
  gpuTest(
    "Text restores draft bytes and identity across native processes and retains them after promotion",
    async () => {
      const profile = await mkdtemp(join(tmpdir(), "yore-native-text-drafts-"));
      try {
        for (const phase of phases) {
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
          expect({
            phase,
            status,
            stderr: status ? stderr : "",
            stdout: status ? stdout : "",
          }).toEqual({ phase, status: 0, stderr: "", stdout: "" });
          expect(stdout).toContain('"resources":0');
        }
      } finally {
        await rm(profile, { recursive: true, force: true });
      }
    },
    30_000,
  );
}
