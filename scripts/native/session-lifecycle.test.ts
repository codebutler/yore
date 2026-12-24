import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { z } from "zod";
const sessionReceiptSchema = z.object({
  action: z.enum(["logoff", "restart", "reset"]).nullable(),
});
import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { SessionAction } from "../../sdk/platform/session.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = process.env.YORE_SKIA_GPU_TESTS === "1";

if (import.meta.main && process.argv[2] === "early-close") {
  const { startNativeDesktop } = await import("./desktop.ts");
  const desktop = await startNativeDesktop({
    library: required(library, "scripts/native/session-lifecycle.test.ts:13"),
    profile: required(process.argv[3], "scripts/native/session-lifecycle.test.ts:13"),
  });
  await desktop.dispose();
  await desktop.ready;
  await desktop.closed;
  assert.equal(desktop.renderer.native.resources, 0);
  console.log("EARLY_CLOSE_OK");
} else if (import.meta.main && process.argv[2] === "launcher-child") {
  const { createNativeStorage, createNativeIdentity } = await import("./desktop.ts");
  const { generateKeypair } = await import("../../sdk/system/identity/internal/keys.ts");
  const { superviseNativeSessions, launchNativeSession } = await import("./session-supervisor.ts");
  const profile = required(process.argv[3], "scripts/native/session-lifecycle.test.ts:23");
  const storage = createNativeStorage(profile);
  storage.local.set("yore.welcome.disabled", "1");
  storage.local.set("yore.saver.disabled", "1");
  storage.dispose();
  const identity = createNativeIdentity(profile);
  await identity.setIdentity({ ...generateKeypair(), screenName: "Launcher Test" });
  identity.dispose();
  await superviseNativeSessions({
    profile,
    launch: (loggedOut) =>
      launchNativeSession({
        library: required(library, "scripts/native/session-lifecycle.test.ts:35"),
        profile,
        loggedOut,
        repository: join(import.meta.dir, "../.."),
      }),
  });
  console.log("SUPERVISOR_CLOSED");
} else if (import.meta.main && process.argv[2] === "child") {
  const profile = required(process.argv[3], "scripts/native/session-lifecycle.test.ts:43");
  const phase = Number(process.argv[4]);
  const loggedOut = process.argv[5] === "true";
  const { createNativeStorage, startNativeDesktop } = await import("./desktop.ts");
  const { endSession } = await import("../../sdk/platform/session.ts");
  const { DesktopInputRouter } =
    await import("../../sdk/system/windows/internal/desktop-input-router.ts");
  const storage = createNativeStorage(profile);
  storage.local.set("yore.welcome.disabled", "1");
  storage.local.set("yore.saver.disabled", "1");
  storage.dispose();
  let action: SessionAction | null = null;
  const desktop = await startNativeDesktop({
    library: required(library, "scripts/native/session-lifecycle.test.ts:56"),
    profile,
    loggedOut,
    bootUser: "Session Test",
    onSessionEnd(next) {
      action = next;
    },
  });
  desktop.ready.catch((error: unknown) => {
    console.error("SESSION BOOT FAILURE", phase, error);
  });
  try {
    if (loggedOut) {
      // Real retained login, driven through the shared pointer router. This
      // proves routed pointer/text input, not physical HID or OS IME acceptance.
      const router = new DesktopInputRouter(
        desktop.renderer.host.inputRoots,
        desktop.owner.windows,
        {
          captureCancellation: () => desktop.renderer.keyboard.captureCancellation(),
          dispatch: () => ({ nativeDefault: "allow", propagation: "continue" }),
        },
      );
      try {
        for (let attempt = 0; attempt < 100 && !desktop.owner.windows.windows().length; attempt++)
          await Bun.sleep(10);
        const win = desktop.owner.windows.windows().find((win) => win.label() === "Log On to Yore");
        assert.ok(win, "logout must gate desktop startup on Log On");
        assert.equal(desktop.owner.runtime.listRunningProcesses().length, 0);
        const tree = desktop.renderer.host.renderer.tree(windowSystem(win).frameId());
        await widgetKernel(win).whenReady();
        for (
          let attempt = 0;
          attempt < 100 && !desktop.renderer.host.renderer.editingTarget();
          attempt++
        )
          await Bun.sleep(10);
        assert.equal(desktop.renderer.host.environment.services.textInput, true);
        assert.ok(tree.focus, "Log On must focus its editable name field");
        assert.equal(tree.scene.get(tree.focus).kind, "text-field");
        assert.ok(
          desktop.renderer.host.renderer.editingTarget(),
          JSON.stringify({
            stopped: tree.stopped,
            visible: tree.visible,
            active: tree.active,
            focus: tree.focus,
            projection: tree.frameProjectionState,
          }),
        );
        const selected = tree.editor(tree.focus).apply({ type: "read" });
        assert.deepEqual(selected.state.selection, { anchor: 0, focus: selected.document.length });
        assert.equal(
          desktop.renderer.host.renderer.textInput({
            type: "text",
            text: `Edited Session ${String(phase)}`,
          }),
          true,
        );
        assert.equal(
          tree.editor(tree.focus).apply({ type: "read" }).document,
          `Edited Session ${String(phase)}`,
        );
        let point: { x: number; y: number } | null = null;
        tree.scene.walk((node) => {
          if (node.state.content.text !== "OK") return;
          const rect = tree.rect(node.id);
          point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        });
        const readPoint = (): typeof point => point;
        const buttonPoint = readPoint();
        assert.ok(buttonPoint);
        for (const type of ["down", "up"] as const)
          router.pointer(
            {
              type,
              ...buttonPoint,
              button: 0,
              buttons: type === "down" ? 1 : 0,
              pointerId: 1,
              pointerType: "mouse",
            },
            { current: () => true },
          );
      } catch (error) {
        console.error("LOGIN PROBE FAILURE", error);
        throw error;
      } finally {
        if (!desktop.renderer.host.environment.disposed) router.dispose();
      }
    }
    await desktop.ready;
    const files = await import("../../sdk/system/files.ts");
    const { loadOrCreate } = await import("../../sdk/system/identity/internal/keys.ts");
    const identity = await loadOrCreate();
    if (loggedOut) assert.equal(identity.screenName, `Edited Session ${String(phase)}`);
    else if (phase === 2) assert.equal(identity.screenName, "Edited Session 1");
    const path = "/Home/Documents/Session lifecycle";
    if (phase === 0) {
      const record = await files.write(path, {
        type: "text",
        body: "persist across sessions\u0000é",
      });
      await writeFile(
        join(profile, "expected.json"),
        JSON.stringify({ id: record.id, publicKey: identity.nostrPubkey }),
      );
    } else {
      const expected = z
        .object({ id: z.string(), publicKey: z.string() })
        .parse(JSON.parse(await readFile(join(profile, "expected.json"), "utf8")));
      if (phase < 3) {
        const record = await files.read(path);
        assert.equal(record.id, expected.id);
        assert.equal(record.body, "persist across sessions\u0000é");
        assert.equal(identity.nostrPubkey, expected.publicKey);
      } else {
        assert.equal(await files.stat(path), null);
        assert.notEqual(identity.nostrPubkey, expected.publicKey);
      }
    }
    await desktop.owner.runtime.openApp("calc");
    const next = (["logoff", "restart", "reset", null] as const)[phase];
    if (next) await endSession(next);
    else await desktop.dispose();
    await desktop.closed;
    assert.equal(desktop.renderer.native.resources, 0);
    process.send?.({ action });
  } finally {
    await desktop.dispose();
    process.disconnect?.();
  }
} else {
  test.skipIf(!library || !gpu)(
    "closing during first-run acquisition cancels pending login admission",
    async () => {
      const profile = await mkdtemp(join(tmpdir(), "yore-early-close-"));
      try {
        const child = Bun.spawn([process.execPath, import.meta.path, "early-close", profile], {
          stdout: "pipe",
          stderr: "pipe",
        });
        const [exit, stdout, stderr] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        expect({ exit, errors: exit ? stderr : "" }).toEqual({ exit: 0, errors: "" });
        expect(stdout).toContain("EARLY_CLOSE_OK");
      } finally {
        await rm(profile, { recursive: true, force: true });
      }
    },
    60_000,
  );
  test.skipIf(!library || !gpu)(
    "production launcher forwards termination and awaits its actual child IPC and natural exit",
    async () => {
      const profile = await mkdtemp(join(tmpdir(), "yore-launcher-lifetime-"));
      const child = Bun.spawn([process.execPath, import.meta.path, "launcher-child", profile], {
        stdout: "pipe",
        stderr: "pipe",
      });
      const errors = new Response(child.stderr).text();
      let output = "";
      let stopped = false;
      try {
        const reader = child.stdout.getReader();
        const decoder = new TextDecoder();
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          output += decoder.decode(chunk.value, { stream: true });
          if (!stopped && output.includes("Native desktop ready.")) {
            stopped = true;
            child.kill("SIGTERM");
          }
        }
        const exit = await child.exited;
        const stderr = await errors;
        expect({ exit, errors: exit ? stderr : "" }).toEqual({ exit: 0, errors: "" });
        expect(stopped).toBe(true);
        expect(output).toContain("SUPERVISOR_CLOSED");
        // It ended by itself: no limit had to end it or go on without a part.
        expect(stderr).not.toMatch(/still open|did not end|not waited for/);
      } finally {
        if (child.exitCode === null) {
          child.kill("SIGTERM");
          await child.exited;
        }
        await rm(profile, { recursive: true, force: true });
      }
    },
    60_000,
  );
  test.skipIf(!library || !gpu)(
    "native sessions await shutdown, gate logout on login, retain bytes/identity and reset only their profile",
    async () => {
      const { superviseNativeSessions } = await import("./session-supervisor.ts");
      const profile = await mkdtemp(join(tmpdir(), "yore-session-lifetimes-"));
      let phase = 0;
      try {
        await superviseNativeSessions({
          profile,
          async launch(loggedOut) {
            let receipt: { action: SessionAction | null } | null = null;
            const child = Bun.spawn(
              [
                process.execPath,
                import.meta.path,
                "child",
                profile,
                String(phase++),
                String(loggedOut),
              ],
              {
                stdout: "pipe",
                stderr: "pipe",
                ipc(message: unknown) {
                  receipt = sessionReceiptSchema.parse(message);
                },
              },
            );
            const [exit, stderr] = await Promise.all([
              child.exited,
              new Response(child.stderr).text(),
              new Response(child.stdout).text(),
            ]);
            expect({ exit, errors: exit ? stderr : "" }).toEqual({ exit: 0, errors: "" });
            const readReceipt = (): { action: SessionAction | null } | null => receipt;
            expect(readReceipt()).not.toBeNull();
            return required(readReceipt(), "Native session receipt missing").action;
          },
        });
        expect(phase).toBe(4);
      } finally {
        await rm(profile, { recursive: true, force: true });
      }
    },
    60_000,
  );
}
