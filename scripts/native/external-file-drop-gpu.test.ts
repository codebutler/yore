import { dlopen, FFIType, ptr } from "bun:ffi";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { startNativeDesktop, createNativeStorage } from "./desktop.ts";
const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = process.env.YORE_SKIA_GPU_TESTS === "1";
if (import.meta.main && ["child", "verify"].includes(process.argv[2]!)) {
  const profile = process.argv[3]!;
  const storage = createNativeStorage(profile);
  storage.local.setItem("yore.saver.disabled", "1");
  storage.local.setItem("yore.welcome.disabled", "1");
  storage.dispose();
  const desktop = await startNativeDesktop({ library: library!, profile, bootUser: "Drop Test" });
  await desktop.ready;
  const sdl = dlopen(
    JSON.parse(await readFile(join(dirname(library!), "manifest.json"), "utf8")).sdl.path,
    { SDL_PushEvent: { args: [FFIType.ptr], returns: FFIType.bool } },
  );
  const fixtures = [
    {
      name: "drop-proof-é.bin",
      key: "drop-proof-é",
      type: "file",
      bytes: new Uint8Array([0, 255, 17, 128, 0]),
    },
    { name: "empty.bin", key: "empty", type: "file", bytes: new Uint8Array() },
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
  function drop(x: number, y: number) {
    push(0x1002, x, y);
    push(0x1004, x, y);
    for (const path of names) push(0x1000, x, y, path);
    push(0x1003, x, y);
  }
  const files = await import("../../sdk/system/files.ts");
  try {
    for (const folder of ["/Home/Desktop", "/Home/Drop Test"]) {
      if (process.argv[2] === "child") {
        if (folder === "/Home/Desktop") drop(700, 400);
        else {
          await files.write(folder, { type: "folder" });
          await (await import("../../apps/filer/filer-window.ts")).openFiler(folder);
          await Bun.sleep(30);
          // Exercise Filer's supported List view. Icon labels independently
          // require paragraph break-word support, tracked with native text.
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
          for (const kind of [0x401, 0x402]) {
            const event = new Uint8Array(128);
            const view = new DataView(event.buffer);
            view.setUint32(0, kind, true);
            view.setUint8(24, 1);
            view.setUint8(25, kind === 0x401 ? 1 : 0);
            view.setFloat32(28, listPoint.x, true);
            view.setFloat32(32, listPoint.y, true);
            assert.ok(sdl.symbols.SDL_PushEvent(ptr(event)));
          }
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
              ? new Uint8Array(Buffer.from(record.body.split(",")[1], "base64"))
              : new Uint8Array(await record.blob.arrayBuffer());
        assert.deepEqual(actual, file.bytes);
      }
    }
    if (process.env.YORE_NATIVE_DROP_SCREENSHOT && process.argv[2] === "child")
      await writeFile(process.env.YORE_NATIVE_DROP_SCREENSHOT, desktop.renderer.screenshot());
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
