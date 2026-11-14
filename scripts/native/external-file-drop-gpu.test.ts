import type { WidgetId } from "../../sdk/platform/renderer/types.ts";
function requiredBlob(value: unknown): Blob {
  if (!(value instanceof Blob)) throw new TypeError("Imported file has no Blob payload");
  return value;
}
import { parseSdlBuildManifest } from "./sdl-build-manifest.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { Window } from "../../sdk/gui/internal/widgets/window.ts";
import { startNativeDesktop, createNativeStorage } from "./desktop.ts";
const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = process.env.YORE_SKIA_GPU_TESTS === "1";
if (
  import.meta.main &&
  ["child", "verify"].includes(
    required(process.argv[2], "scripts/native/external-file-drop-gpu.test.ts:11"),
  )
) {
  const profile = required(process.argv[3], "scripts/native/external-file-drop-gpu.test.ts:12");
  const storage = createNativeStorage(profile);
  storage.local.set("yore.saver.disabled", "1");
  storage.local.set("yore.welcome.disabled", "1");
  storage.dispose();
  const desktop = await startNativeDesktop({
    library: required(library, "scripts/native/external-file-drop-gpu.test.ts:18"),
    profile,
    bootUser: "Drop Test",
    rtcLibrary: join(profile, "missing-rtc.dylib"),
  });
  await desktop.ready;
  const sdl = dlopen(
    parseSdlBuildManifest(
      await readFile(
        join(
          dirname(required(library, "scripts/native/external-file-drop-gpu.test.ts:25")),
          "manifest.json",
        ),
        "utf8",
      ),
    ).sdl.path,
    { SDL_PushEvent: { args: [FFIType.ptr], returns: FFIType.bool } },
  );
  const screenshot = async () => {
    const deadline = performance.now() + 1000;
    for (;;) {
      try {
        return desktop.renderer.screenshot();
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !error.message.includes("presentation backpressure") ||
          performance.now() >= deadline
        )
          throw error;
        await Bun.sleep(16);
      }
    }
  };
  const fixtures = [
    {
      name: "drop-proof-é.bin",
      key: "drop-proof-é",
      type: "file",
      bytes: new Uint8Array([0, 255, 17, 128, 0]),
    },
    { name: "empty.bin", key: "empty", type: "file", bytes: new Uint8Array() },
    {
      name: "abcdefghijklmnopqrstuvwxyzéabcdefghijklmnopqrstuvwxyz.bin",
      key: "abcdefghijklmnopqrstuvwxyzéabcdefghijklmnopqrstuvwxyz",
      type: "file",
      bytes: new Uint8Array([42]),
    },
    {
      name: "paragraph.txt",
      key: "paragraph",
      type: "txt",
      bytes: new TextEncoder().encode("Original text, é.\n"),
    },
    {
      name: "pixel.png",
      key: "pixel",
      type: "image",
      bytes: new Uint8Array(
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          "base64",
        ),
      ),
    },
  ];
  const names: Uint8Array[] = [];
  for (const file of fixtures) {
    const path = join(profile, file.name);
    await writeFile(path, file.bytes);
    names.push(new TextEncoder().encode(path + "\0"));
  }
  function push(kind: number, x: number, y: number, path?: Uint8Array) {
    const event = new Uint8Array(128);
    const view = new DataView(event.buffer);
    view.setUint32(0, kind, true);
    view.setFloat32(20, x, true);
    view.setFloat32(24, y, true);
    if (path) view.setBigUint64(40, BigInt(ptr(path)), true);
    assert.ok(sdl.symbols.SDL_PushEvent(ptr(event)), "SDL queue rejected event");
  }
  function click(x: number, y: number) {
    for (const kind of [0x401, 0x402]) {
      const event = new Uint8Array(128);
      const view = new DataView(event.buffer);
      view.setUint32(0, kind, true);
      view.setUint8(24, 1);
      view.setUint8(25, kind === 0x401 ? 1 : 0);
      view.setFloat32(28, x, true);
      view.setFloat32(32, y, true);
      assert.ok(sdl.symbols.SDL_PushEvent(ptr(event)));
    }
  }
  function drop(x: number, y: number) {
    push(0x1002, x, y);
    push(0x1004, x, y);
    for (const path of names) push(0x1000, x, y, path);
    push(0x1003, x, y);
  }
  const files = await import("../../sdk/system/files.ts");
  let filerWindow: Window | undefined;
  try {
    for (const folder of ["/Home/Desktop", "/Home/Drop Test"]) {
      if (process.argv[2] === "child") {
        if (folder === "/Home/Desktop") drop(700, 400);
        else {
          await files.write(folder, { type: "folder" });
          const opened = await (await import("../../apps/filer/filer-window.ts")).openFiler(folder);
          assert.ok(opened instanceof Window);
          filerWindow = opened;
          await Bun.sleep(30);
          // Exercise the real List view before dropping into its folder body.
          let listPoint: { x: number; y: number } | undefined;
          for (const root of desktop.renderer.host.inputRoots.snapshot().roots) {
            const tree = desktop.renderer.host.renderer.tree(root.rootId);
            tree.scene.walk((node) => {
              if (node.state.semantics.label === "List view") {
                const rect = tree.rect(node.id);
                listPoint = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
              }
            });
          }
          assert.ok(listPoint, "Filer List view button missing");
          click(listPoint.x, listPoint.y);
          await Bun.sleep(30);
          const roots = desktop.renderer.host.inputRoots.snapshot().roots;
          let area = 0;
          let point: { x: number; y: number } | undefined;
          for (const root of roots) {
            const tree = desktop.renderer.host.renderer.tree(root.rootId);
            // Filer's folder body is the largest target in its foreground root.
            if (root === roots[0]) continue;
            tree.scene.walk((node) => {
              if (!node.state.interactions.fileDropTarget) return;
              const rect = tree.rect(node.id);
              if (rect.width * rect.height > area) {
                area = rect.width * rect.height;
                point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
              }
            });
          }
          assert.ok(point, "Filer folder drop target missing");
          drop(point.x, point.y);
        }
      }
      for (const file of fixtures) {
        let record: Awaited<ReturnType<typeof files.read>> | undefined;
        for (let n = 0; n < 100; n++) {
          try {
            record = await files.read(`${folder}/${file.key}`);
            break;
          } catch {
            await Bun.sleep(20);
          }
        }
        assert.ok(record, `Drop did not import ${folder}/${file.key}`);
        assert.equal(record.type, file.type);
        assert.equal(record.origName, file.name);
        const actual =
          file.type === "txt"
            ? new TextEncoder().encode(record.body)
            : file.type === "image"
              ? new Uint8Array(
                  Buffer.from(
                    required(record.body, "Imported image has no data URL").split(",")[1],
                    "base64",
                  ),
                )
              : new Uint8Array(await requiredBlob(record.blob).arrayBuffer());
        assert.deepEqual(actual, file.bytes);
      }
    }
    if (process.argv[2] === "child") {
      let rendered = false;
      const read_rendered = (): boolean => rendered;
      for (let retry = 0; retry < 100 && !read_rendered(); retry++) {
        for (const root of desktop.renderer.host.inputRoots.snapshot().roots) {
          const tree = desktop.renderer.host.renderer.tree(root.rootId);
          let table = false;
          const labels = new Set<string>();
          tree.scene.walk((node) => {
            if (node.state.semantics.role === "grid") table = true;
            if (node.state.content.text) labels.add(node.state.content.text);
          });
          const readTable = (): boolean => table;
          if (readTable() && fixtures.every((file) => labels.has(file.key))) {
            rendered = true;
            const headers: { left: number; width: number; bottom: number }[] = [];
            tree.scene.walk((node) => {
              if (node.state.semantics.role === "columnheader") headers.push(tree.rect(node.id));
            });
            assert.equal(headers.length, 4);
            for (let i = 1; i < headers.length; i++)
              assert.equal(headers[i].left, headers[i - 1].left + headers[i - 1].width);
            tree.scene.walk((node) => {
              if (
                node.state.semantics.role !== "row" ||
                !node.children.every((id) => tree.scene.get(id).state.semantics.role === "cell")
              )
                return;
              assert.equal(node.children.length, headers.length);
              node.children.forEach((id, index) => {
                const rect = tree.rect(id);
                assert.equal(rect.left, headers[index].left);
                assert.equal(rect.width, headers[index].width);
                assert.ok(rect.height > 0 && rect.top >= headers[index].bottom);
              });
            });
          }
        }
        if (!read_rendered()) await Bun.sleep(20);
      }
      assert.ok(rendered, "Filer must render every imported row before acceptance");
      // Opening effects deliberately retain a snapshot until their duration ends.
      await Bun.sleep(600);
    }
    if (process.env.YORE_NATIVE_DROP_SCREENSHOT && process.argv[2] === "child")
      await writeFile(process.env.YORE_NATIVE_DROP_SCREENSHOT, await screenshot());
    if (process.argv[2] === "child") {
      for (const mode of ["Icon view", "Column view", "List view"]) {
        let point: { x: number; y: number } | undefined;
        for (const root of desktop.renderer.host.inputRoots.snapshot().roots) {
          const tree = desktop.renderer.host.renderer.tree(root.rootId);
          tree.scene.walk((node) => {
            if (node.state.semantics.label === mode) {
              const rect = tree.rect(node.id);
              point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
            }
          });
        }
        assert.ok(point, `${mode} button missing`);
        click(point.x, point.y);
        let switched = false;
        const read_switched = (): boolean => switched;
        for (let retry = 0; retry < 100 && !read_switched(); retry++) {
          for (const root of desktop.renderer.host.inputRoots.snapshot().roots) {
            const tree = desktop.renderer.host.renderer.tree(root.rootId);
            tree.scene.walk((node) => {
              if (node.state.semantics.label === mode && node.state.semantics.pressed)
                switched = true;
            });
          }
          if (!read_switched()) await Bun.sleep(20);
        }
        assert.ok(switched, `${mode} must become selected`);
        // Paint every switched mode, including paragraph-backed icon labels.
        const image = await screenshot();
        if (process.env.YORE_NATIVE_DROP_SCREENSHOT)
          await writeFile(
            process.env.YORE_NATIVE_DROP_SCREENSHOT.replace(/\.png$/, `-${mode.split(" ")[0]}.png`),
            image,
          );
      }
      assert.ok(filerWindow);
      filerWindow.setGeometry({ left: 40, top: 80, width: 900, height: 440 });
      const wide = await screenshot();
      const filerTree = desktop.renderer.host.inputRoots
        .snapshot()
        .roots.map((root) => desktop.renderer.host.renderer.tree(root.rootId))
        .find((tree) => {
          let found = false;
          tree.scene.walk((node) => {
            if (node.state.semantics.role === "grid") found = true;
          });
          const readFound = (): boolean => found;
          return readFound();
        });
      assert.ok(filerTree);
      let firstRow: WidgetId | undefined;
      filerTree.scene.walk((node) => {
        if (
          firstRow === undefined &&
          node.state.semantics.role === "row" &&
          node.children.every((id) => filerTree.scene.get(id).state.semantics.role === "cell")
        )
          firstRow = node.id;
      });
      assert.ok(firstRow !== undefined);
      const rowRect = filerTree.rect(firstRow);
      click(rowRect.left + 30, rowRect.top + rowRect.height / 2);
      let selected = false;
      const read_selected = (): boolean => selected;
      for (let retry = 0; retry < 100 && !read_selected(); retry++) {
        filerTree.scene.walk((node) => {
          if (node.state.semantics.role === "row" && node.state.semantics.selected) selected = true;
        });
        if (!read_selected()) await Bun.sleep(20);
      }
      assert.ok(selected, "Clicking a retained table row must select the real file");

      for (const root of desktop.renderer.host.inputRoots.snapshot().roots) {
        const tree = desktop.renderer.host.renderer.tree(root.rootId);
        tree.scene.walk((node) => {
          if (node.state.semantics.role === "columnheader") {
            const rect = tree.rect(node.id);
            assert.ok(
              rect.width > 0 && rect.right <= 940,
              "Every column must fit the widened Filer",
            );
          }
        });
      }
      if (process.env.YORE_NATIVE_DROP_SCREENSHOT)
        await writeFile(
          process.env.YORE_NATIVE_DROP_SCREENSHOT.replace(/\.png$/, "-wide.png"),
          wide,
        );
    }
  } finally {
    await desktop.dispose();
    await desktop.closed;
    assert.equal(desktop.renderer.native.resources, 0);
    console.log("DROP_CLOSED");
    sdl.close();
  }
} else {
  test.skipIf(!library || !gpu)(
    "real SDL file drop imports exact bytes through the shared Metal desktop and exits naturally",
    async () => {
      const profile = await mkdtemp(join(tmpdir(), "yore-file-drop-gpu-"));
      try {
        for (const mode of ["child", "verify"]) {
          const child = Bun.spawn([process.execPath, import.meta.path, mode, profile], {
            stdout: "pipe",
            stderr: "pipe",
          });
          const [exit, output, error] = await Promise.all([
            child.exited,
            new Response(child.stdout).text(),
            new Response(child.stderr).text(),
          ]);
          expect({ exit, error: exit ? error : "" }).toEqual({ exit: 0, error: "" });
          expect(output).toContain("DROP_CLOSED");
        }
      } finally {
        await rm(profile, { recursive: true });
      }
    },
    60_000,
  );
}
