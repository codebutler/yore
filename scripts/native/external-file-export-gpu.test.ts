import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { dlopen, FFIType } from "bun:ffi";
import { mkdtemp, mkdir, rm, chmod, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const enabled =
  !!library &&
  process.env.YORE_SKIA_GPU_TESTS === "1" &&
  process.env.YORE_NATIVE_OS_DRAG_TESTS === "1";
function input(path: string) {
  return dlopen(path, {
    pointer_global: {
      args: [FFIType.i32, FFIType.f64, FFIType.f64, FFIType.i32],
      returns: FFIType.i32,
    },
    console_available: { args: [], returns: FFIType.i32 },
    screen_height: { args: [], returns: FFIType.f64 },
    activate_source: { args: [FFIType.f64, FFIType.f64], returns: FFIType.void },
    escape: { args: [FFIType.i32], returns: FFIType.void },
  });
}

if (import.meta.main && process.argv[2] === "driver") {
  console.error("DRIVER_START", process.argv.slice(4));
  const host = input(
    required(process.argv[3], "scripts/native/external-file-export-gpu.test.ts:28"),
  );
  const values = process.argv.slice(4, 9).map(Number);
  const pid = required(values[0], "expected pid"),
    x = required(values[1], "expected start x"),
    y = required(values[2], "expected start y"),
    tx = required(values[3], "expected end x"),
    ty = required(values[4], "expected end y");
  const pointer = (kind: number, px: number, py: number) =>
    host.symbols.pointer_global(kind, px, py, kind === 2 ? pid : 0);
  try {
    assert.equal(
      pointer(5, x, y),
      1,
      "OS-queued input needs accessibility permission for this test driver",
    );
    await Bun.sleep(100);
    pointer(1, x, y);
    await Bun.sleep(150);
    pointer(6, x + 8, y);
    await Bun.sleep(100);
    for (let step = 1; step <= 12; step++) {
      pointer(6, x + ((tx - x) * step) / 12, y + ((ty - y) * step) / 12);
      await Bun.sleep(100);
    }
    if (process.argv[9] === "cancel") host.symbols.escape(pid);
    pointer(2, tx, ty);
    await Bun.sleep(100);
  } finally {
    host.close();
  }
} else if (import.meta.main && process.argv[2] === "source") {
  const root = required(process.argv[3], "scripts/native/external-file-export-gpu.test.ts:54");
  const mode = required(process.argv[4], "scripts/native/external-file-export-gpu.test.ts:55");
  const destination = join(root, "destination");
  await mkdir(destination);
  if (mode === "failure") await chmod(destination, 0o500);
  const { createNativeStorage, startNativeDesktop } = await import("./desktop.ts");
  const profile = join(root, "profile");
  await mkdir(profile);
  const storage = createNativeStorage(profile);
  storage.local.set("yore.saver.disabled", "1");
  storage.local.set("yore.welcome.disabled", "1");
  storage.dispose();
  const desktop = await startNativeDesktop({
    library: required(library, "scripts/native/external-file-export-gpu.test.ts:67"),
    profile,
    bootUser: "Export Test",
    rtcLibrary: join(profile, "missing-rtc.dylib"),
    trace: (record) => {
      if (process.env.YORE_NATIVE_FILE_DRAG_TRACE && record.kind === "input-received")
        console.error("INPUT", record);
    },
  });
  const host = input(join(root, "input.dylib"));
  const receiver = Bun.spawn([join(root, "receiver"), destination], {
    stdout: "pipe",
    stderr: "inherit",
  });
  let expectedFailure = false;
  const failures: unknown[] = [];
  let admitted = false;
  const exportFile = required(
    desktop.renderer.host.renderer.exportFile,
    "scripts/native/external-file-export-gpu.test.ts:84",
  );
  desktop.renderer.host.renderer.exportFile = (file) => {
    const result = exportFile(file);
    admitted ||= result;
    if (result)
      assert.throws(() => {
        desktop.renderer.window.dispose();
      }, /pending file export/);
    return result;
  };
  try {
    assert.equal(
      host.symbols.console_available(),
      1,
      "OS drag tests require an unlocked macOS console",
    );
    await desktop.ready;
    const files = await import("../../sdk/system/files.ts");
    const bytes = mode === "empty" ? new Uint8Array() : new Uint8Array([0, 255, 17]);
    const name = "export-é.bin";
    await files.write(`/Home/Desktop/${name}`, {
      type: "file",
      mime: "application/octet-stream",
      blob: new Blob([bytes]),
      size: bytes.length,
    });
    let point: { x: number; y: number } | undefined;
    for (let retry = 0; retry < 100 && !point; retry++) {
      for (const root of desktop.renderer.host.inputRoots.snapshot().roots) {
        const tree = desktop.renderer.host.renderer.tree(root.rootId);
        tree.scene.walk((node) => {
          if (node.state.content.text === name) {
            const rect = tree.rect(node.id);
            point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
          }
        });
      }
      const readPoint = (): typeof point => point;
      if (!readPoint()) await Bun.sleep(10);
    }
    assert.ok(point, "shared desktop export icon missing");
    const position = desktop.renderer.window.windowInfo();
    assert.ok(
      position.left > 280,
      "test display must leave room for the independent receiver left of Yore",
    );
    console.error("SOURCE_READY", mode, point, position);
    const ready = receiver.stdout.getReader();
    const message = await ready.read();
    ready.releaseLock();
    assert.equal(new TextDecoder().decode(message.value), "READY\n");
    host.symbols.activate_source(point.x, point.y);
    await Bun.sleep(100);
    const driver = Bun.spawn(
      [
        process.execPath,
        import.meta.path,
        "driver",
        join(root, "input.dylib"),
        String(process.pid),
        String(position.left + point.x),
        String(position.top + point.y),
        "150",
        String(host.symbols.screen_height() - 230),
        mode,
      ],
      { stdout: "inherit", stderr: "inherit" },
    );
    assert.equal(await driver.exited, 0);
    console.error("DRIVER_DONE", mode);
    assert.ok(admitted, "OS gesture did not start a native file promise");
    try {
      while (desktop.renderer.window.fileExportPending()) await Bun.sleep(4);
    } catch (error) {
      if (mode !== "failure") throw error;
      expectedFailure = true;
    }
    if (mode === "cancel") {
      await assert.rejects(readFile(join(destination, name)), { code: "ENOENT" });
    } else {
      console.error("WAIT_RECEIVER", mode);
      assert.equal(await receiver.exited, 0);
      if (mode === "failure") assert.ok(expectedFailure, "failed OS write must remain a failure");
      else assert.deepEqual(new Uint8Array(await readFile(join(destination, name))), bytes);
    }
  } catch (error) {
    failures.push(error);
  } finally {
    try {
      await desktop.dispose();
      await desktop.closed;
    } catch (error) {
      if (!expectedFailure) failures.push(error);
    } finally {
      assert.equal(desktop.renderer.native.resources, 0);
      host.close();
      if (receiver.exitCode === null) receiver.kill("SIGTERM");
      await receiver.exited;
      await chmod(destination, 0o700);
    }
  }
  if (failures.length) throw new AggregateError(failures, "Native export acceptance failed");
  console.log("EXPORT_CLOSED", mode);
} else {
  for (const mode of ["binary", "empty", "cancel", "failure"]) {
    test.skipIf(!enabled)(
      `OS file-promise export: ${mode}, exact bytes and natural native shutdown`,
      async () => {
        const root = await mkdtemp(join(tmpdir(), "yore-file-export-"));
        try {
          for (const [source, output, flags] of [
            ["file-drag-receiver.test.mm", "receiver", []],
            ["file-drag-input.test.mm", "input.dylib", ["-dynamiclib"]],
          ] as const) {
            const build = Bun.spawn(
              [
                "xcrun",
                "clang++",
                "-fobjc-arc",
                ...flags,
                join(import.meta.dir, source),
                "-framework",
                "AppKit",
                "-framework",
                "ApplicationServices",
                "-o",
                join(root, output),
              ],
              { stdout: "pipe", stderr: "pipe" },
            );
            const [code, error] = await Promise.all([
              build.exited,
              new Response(build.stderr).text(),
              new Response(build.stdout).text(),
            ]);
            expect({ code, error: code ? error : "" }).toEqual({ code: 0, error: "" });
          }
          const preflight = input(join(root, "input.dylib"));
          try {
            expect(
              preflight.symbols.console_available(),
              "OS drag tests require an unlocked macOS console",
            ).toBe(1);
          } finally {
            preflight.close();
          }
          const source = Bun.spawn([process.execPath, import.meta.path, "source", root, mode], {
            stdout: "pipe",
            stderr: "inherit",
          });
          const [code, output, error] = await Promise.all([
            source.exited,
            new Response(source.stdout).text(),
            Promise.resolve("see inherited diagnostics"),
          ]);
          expect({ code, error: code ? error : "" }).toEqual({ code: 0, error: "" });
          expect(output).toContain(`EXPORT_CLOSED ${mode}`);
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      },
      60_000,
    );
  }
}
