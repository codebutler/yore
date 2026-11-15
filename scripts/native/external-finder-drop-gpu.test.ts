import { required } from "../../sdk/std/testing/required.ts";
// Finder-origin OS drag through AppKit into the native desktop (#1394).
// Pointer events are OS-queued, not physical HID evidence. Requires an unlocked
// console and Accessibility permission for the Bun test driver.
import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { dlopen, FFIType } from "bun:ffi";
import { basename, join } from "node:path";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const enabled =
  !!library &&
  process.env.YORE_SKIA_GPU_TESTS === "1" &&
  process.env.YORE_NATIVE_OS_DRAG_TESTS === "1";

if (import.meta.main && process.argv[2] === "target") {
  const root = required(process.argv[3], "scripts/native/external-finder-drop-gpu.test.ts:18");
  const samples = [
    { name: "finder-é.bin", bytes: new Uint8Array([0, 255, 17, 128, 0]), type: "file" },
    { name: "empty.txt", bytes: new Uint8Array(), type: "file" },
  ] as const;
  const profile = join(root, "profile");
  const { createNativeStorage, startNativeDesktop } = await import("./desktop.ts");
  await mkdir(profile);
  const storage = createNativeStorage(profile);
  storage.local.set("yore.saver.disabled", "1");
  storage.local.set("yore.welcome.disabled", "1");
  storage.dispose();
  const desktop = await startNativeDesktop({
    library: required(library, "scripts/native/external-finder-drop-gpu.test.ts:31"),
    profile,
    bootUser: "Finder Drop Test",
    rtcLibrary: join(profile, "missing-rtc.dylib"),
  });
  const host = dlopen(join(root, "input.dylib"), {
    pointer_global: {
      args: [FFIType.i32, FFIType.f64, FFIType.f64, FFIType.i32],
      returns: FFIType.i32,
    },
    activate_source: { args: [FFIType.f64, FFIType.f64], returns: FFIType.void },
    console_available: { args: [], returns: FFIType.i32 },
    finder_selected_frame: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    finder_place_window: {
      args: [FFIType.ptr, FFIType.f64, FFIType.f64, FFIType.f64, FFIType.f64, FFIType.ptr],
      returns: FFIType.i32,
    },
    finder_close_window: { args: [FFIType.ptr], returns: FFIType.i32 },
  });
  const finderFolder = new TextEncoder().encode(basename(root) + "\0");
  const oldFrame = new Float64Array(4);
  let placed = false;
  try {
    assert.equal(host.symbols.console_available(), 1, "test requires an unlocked macOS console");
    await desktop.ready;
    const files = await import("../../sdk/system/files.ts");
    const window = desktop.renderer.window.windowInfo();
    assert.ok(window.left > 280, "Finder needs room beside the native window");
    host.symbols.activate_source(420, 320);
    for (const sample of samples) {
      const before = new Set((await files.list("/Home/Desktop")).map((entry) => entry.name));
      const reveal = Bun.spawn(["open", "-R", join(root, sample.name)], { stderr: "pipe" });
      const [revealExit, revealError] = await Promise.all([
        reveal.exited,
        new Response(reveal.stderr).text(),
      ]);
      assert.equal(revealExit, 0, revealError);
      await Bun.sleep(500); // Finder's selection update follows open -R's exit.
      for (let attempt = 0; attempt < 30 && !placed; attempt++) {
        placed = host.symbols.finder_place_window(finderFolder, 20, 100, 320, 470, oldFrame) === 1;
        if (!placed) await Bun.sleep(100);
      }
      assert.ok(placed, "Finder did not open the test folder with an Accessibility window");
      let selected = false;
      const rect = new Float64Array(4);
      for (let attempt = 0; attempt < 30 && !selected; attempt++) {
        selected = host.symbols.finder_selected_frame(finderFolder, rect) === 1;
        if (!selected) await Bun.sleep(100);
      }
      assert.ok(selected, `Finder did not expose the selected ${sample.name} rectangle`);
      const from = {
        x:
          required(rect[0], "expected selected rectangle slot") +
          Math.min(30, required(rect[2], "expected selected rectangle slot") / 2),
        y:
          required(rect[1], "expected selected rectangle slot") +
          required(rect[3], "expected selected rectangle slot") / 2,
      };
      const to = { x: window.left + 420, y: window.top + 320 };
      assert.ok(to.x > 520, "drop point must lie beyond Finder's window");
      const pointer = (kind: number, x: number, y: number) =>
        host.symbols.pointer_global(kind, x, y, 0);
      assert.equal(pointer(5, from.x, from.y), 1, "test driver needs Accessibility permission");
      await Bun.sleep(100);
      pointer(1, from.x, from.y);
      await Bun.sleep(250);
      pointer(6, from.x + 8, from.y);
      await Bun.sleep(120);
      for (let step = 1; step <= 16; step++) {
        pointer(6, from.x + ((to.x - from.x) * step) / 16, from.y + ((to.y - from.y) * step) / 16);
        await Bun.sleep(110);
      }
      pointer(2, to.x, to.y);
      let added: Awaited<ReturnType<typeof files.list>> = [];
      for (let attempt = 0; attempt < 200; attempt++) {
        added = (await files.list("/Home/Desktop")).filter(
          (entry) =>
            !before.has(required(entry.name, "Imported entry name missing")) &&
            !required(entry.name, "Imported entry name missing").startsWith(".import-"),
        );
        if (added.length) break;
        await Bun.sleep(30);
      }
      assert.equal(
        added.length,
        1,
        `Finder imported ${added.map((entry) => entry.name).join(",")}`,
      );
      const record = await files.read(
        `/Home/Desktop/${String(required(added[0], "scripts/native/external-finder-drop-gpu.test.ts:106").name)}`,
      );
      assert.equal(record.origName, sample.name);
      assert.equal(record.type, sample.type);
      if (sample.name === "empty.txt")
        assert.match(required(record.mime, "Imported text MIME missing"), /^text\/plain/);
      else assert.equal(record.mime, "application/octet-stream");
      const bytes = new Uint8Array(
        await (
          await files.readBlob(
            `/Home/Desktop/${String(required(added[0], "scripts/native/external-finder-drop-gpu.test.ts:112").name)}`,
          )
        ).arrayBuffer(),
      );
      assert.deepEqual(bytes, sample.bytes);
      console.log("FINDER_DROP_IMPORTED", record.origName, [...bytes]);
    }
  } finally {
    if (placed && host.symbols.finder_close_window(finderFolder) !== 1)
      host.symbols.finder_place_window(
        finderFolder,
        oldFrame[0],
        oldFrame[1],
        oldFrame[2],
        oldFrame[3],
        null,
      );
    await desktop.dispose();
    await desktop.closed;
    assert.equal(desktop.renderer.native.resources, 0);
    host.close();
  }
  console.log("FINDER_DROP_CLOSED");
} else {
  test.skipIf(!enabled)(
    "Finder-origin Unicode binary and empty files enter the native desktop through the OS drag server",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "yore-finder-drop-"));
      try {
        await writeFile(join(root, "finder-é.bin"), new Uint8Array([0, 255, 17, 128, 0]));
        await writeFile(join(root, "empty.txt"), new Uint8Array());
        const build = Bun.spawn(
          [
            "xcrun",
            "clang++",
            "-fobjc-arc",
            "-dynamiclib",
            join(import.meta.dir, "file-drag-input.test.mm"),
            "-framework",
            "AppKit",
            "-framework",
            "ApplicationServices",
            "-o",
            join(root, "input.dylib"),
          ],
          { stderr: "pipe" },
        );
        const [buildExit, buildError] = await Promise.all([
          build.exited,
          new Response(build.stderr).text(),
        ]);
        expect(buildExit, buildError).toBe(0);
        const target = Bun.spawn([process.execPath, import.meta.path, "target", root], {
          stdout: "pipe",
          stderr: "pipe",
        });
        const [exit, output, error] = await Promise.all([
          target.exited,
          new Response(target.stdout).text(),
          new Response(target.stderr).text(),
        ]);
        if (exit !== 0)
          throw new Error(`Finder target exited ${String(exit)}:\n${output}\n${error}`);
        expect(output).toContain("FINDER_DROP_CLOSED");
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
    90_000,
  );
}
