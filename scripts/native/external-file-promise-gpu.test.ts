import { required } from "../../sdk/std/testing/required.ts";
// Inbound file promises through the real drag server (#1394): an independent
// AppKit source app (file-promise-source.test.mm) offers files that do not
// exist yet, OS-queued pointer events drag them onto Yore's Desktop, and the
// imported records are checked byte for byte. Needs an unlocked console and
// accessibility permission for the test driver. NOT physical HID evidence.
import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { dlopen, FFIType } from "bun:ffi";
import { mkdtemp, mkdir, rm, readdir } from "node:fs/promises";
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
const SOURCE = { x: 150, yFromBottom: 230 }; // the source window's centre

if (import.meta.main && process.argv[2] === "target") {
  const root = required(process.argv[3], "scripts/native/external-file-promise-gpu.test.ts:33");
  const mode = required(process.argv[4], "scripts/native/external-file-promise-gpu.test.ts:34");
  const { createNativeStorage, startNativeDesktop } = await import("./desktop.ts");
  const profile = join(root, "profile");
  await mkdir(profile);
  const storage = createNativeStorage(profile);
  storage.local.set("yore.saver.disabled", "1");
  storage.local.set("yore.welcome.disabled", "1");
  storage.dispose();
  const reported: string[] = [];
  const consoleError = console.error;
  console.error = (...args: unknown[]) => {
    if (args[0] === "[native-file-transfer]") reported.push(String(args[1]));
    consoleError(...args);
  };
  const desktop = await startNativeDesktop({
    library: required(library, "scripts/native/external-file-promise-gpu.test.ts:49"),
    profile,
    bootUser: "Promise Test",
    rtcLibrary: join(profile, "missing-rtc.dylib"),
  });
  const host = input(join(root, "input.dylib"));
  const failures: unknown[] = [];
  let source: ReturnType<typeof Bun.spawn> | undefined;
  try {
    assert.equal(host.symbols.console_available(), 1, "OS drag tests require an unlocked console");
    await desktop.ready;
    const files = await import("../../sdk/system/files.ts");
    const before = new Set((await files.list("/Home/Desktop")).map((entry) => entry.name));
    const promiseRoots = async () =>
      (await readdir(tmpdir())).filter((name) => name.startsWith("yore-promise-")).length;
    const rootsBefore = await promiseRoots();
    const position = desktop.renderer.window.windowInfo();
    assert.ok(position.left > 280, "test display must leave room for the source left of Yore");
    // Put Yore ahead of unrelated app windows before the source floats above
    // it. Otherwise the queued release can land on an occluding window.
    host.symbols.activate_source(420, 320);
    source = Bun.spawn([join(root, "source"), mode], { stdout: "pipe", stderr: "inherit" });
    const reader = (source.stdout as ReadableStream<Uint8Array>).getReader();
    assert.equal(new TextDecoder().decode((await reader.read()).value), "READY\n");
    await Bun.sleep(300);
    const from = { x: SOURCE.x, y: host.symbols.screen_height() - SOURCE.yFromBottom };
    const to = { x: position.left + 420, y: position.top + 320 };
    const pid = source.pid;
    const pointer = (kind: number, x: number, y: number) =>
      host.symbols.pointer_global(kind, x, y, kind === 2 ? pid : 0);
    assert.equal(pointer(5, from.x, from.y), 1, "the test driver needs accessibility permission");
    await Bun.sleep(100);
    pointer(1, from.x, from.y);
    await Bun.sleep(150);
    pointer(6, from.x + 8, from.y);
    await Bun.sleep(100);
    for (let step = 1; step <= 12; step++) {
      pointer(6, from.x + ((to.x - from.x) * step) / 12, from.y + ((to.y - from.y) * step) / 12);
      await Bun.sleep(100);
    }
    if (mode === "cancel") host.symbols.escape(pid);
    pointer(2, to.x, to.y);
    // The source exits once its drag ended and every promise was written.
    const done = new TextDecoder().decode((await reader.read()).value);
    reader.releaseLock();
    assert.match(done, /^SOURCE_DONE/);
    assert.equal(await source.exited, 0);
    const added = async () =>
      (await files.list("/Home/Desktop")).filter(
        (entry) =>
          !before.has(required(entry.name, "Imported entry name missing")) &&
          !required(entry.name, "Imported entry name missing").startsWith(".import-"),
      );
    if (mode === "files" || mode === "folder") {
      const want = mode === "files" ? 2 : 1;
      let entries = await added();
      for (let n = 0; n < 250 && entries.length < want; n++) {
        await Bun.sleep(20);
        entries = await added();
      }
      assert.equal(entries.length, want, `imported ${entries.map((e) => e.name).join(",")}`);
      if (mode === "files") {
        const byOrig = new Map<string, Awaited<ReturnType<typeof files.read>>>();
        for (const entry of entries) {
          const record = await files.read(`/Home/Desktop/${String(entry.name)}`);
          byOrig.set(
            record.origName ?? required(entry.name, "Imported entry name missing"),
            record,
          );
        }
        const binary = byOrig.get("promised-é.bin");
        assert.ok(binary, `no promised-é.bin among ${[...byOrig.keys()].join(",")}`);
        assert.deepEqual(
          new Uint8Array(
            await (
              await files.readBlob(
                required(binary.path, "scripts/native/external-file-promise-gpu.test.ts:117"),
              )
            ).arrayBuffer(),
          ),
          new Uint8Array([0, 255, 17]),
        );
        const empty = byOrig.get("empty.txt");
        assert.ok(empty, "no empty.txt");
        assert.equal(empty.body ?? "", "");
      } else {
        assert.equal(
          required(entries[0], "scripts/native/external-file-promise-gpu.test.ts:124").name,
          "Promised Folder",
        );
        const inner = await files.list("/Home/Desktop/Promised Folder");
        assert.equal(inner.length, 1);
        assert.deepEqual(
          new Uint8Array(
            await (
              await files.readBlob(
                `/Home/Desktop/Promised Folder/${String(required(inner[0], "scripts/native/external-file-promise-gpu.test.ts:130").name)}`,
              )
            ).arrayBuffer(),
          ),
          new Uint8Array([9, 8, 7]),
        );
      }
    } else {
      await Bun.sleep(1000);
      assert.deepEqual(
        (await added()).map((entry) => entry.name),
        [],
      );
      if (mode === "failure")
        assert.ok(
          reported.some((line) => line.includes("the source could not write")),
          `a failed promise must be reported: ${reported.join(",")}`,
        );
    }
    // The directory the host made for the drop is gone once it was read.
    assert.ok((await promiseRoots()) <= rootsBefore, "a materialized promise was left behind");
  } catch (error) {
    failures.push(error);
  } finally {
    try {
      await desktop.dispose();
      await desktop.closed;
    } catch (error) {
      failures.push(error);
    }
    assert.equal(desktop.renderer.native.resources, 0);
    host.close();
    if (source && source.exitCode === null) source.kill("SIGTERM");
  }
  if (failures.length) throw new AggregateError(failures, "Native promise acceptance failed");
  console.log("PROMISE_CLOSED", mode);
} else {
  for (const mode of ["files", "folder", "failure", "cancel"]) {
    test.skipIf(!enabled)(
      `OS file-promise import: ${mode}, exact bytes and natural native shutdown`,
      async () => {
        const root = await mkdtemp(join(tmpdir(), "yore-file-promise-in-"));
        try {
          for (const [source, output, flags] of [
            ["file-promise-source.test.mm", "source", []],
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
          const target = Bun.spawn([process.execPath, import.meta.path, "target", root, mode], {
            stdout: "pipe",
            stderr: "inherit",
          });
          const [code, output] = await Promise.all([
            target.exited,
            new Response(target.stdout).text(),
          ]);
          if (code !== 0)
            throw new Error(`target exited ${String(code)}:
${output}`);
          expect(output).toContain(`PROMISE_CLOSED ${mode}`);
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      },
      90_000,
    );
  }
}
