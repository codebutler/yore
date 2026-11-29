import { parseSdlBuildManifest } from "./sdl-build-manifest.ts";
import { required } from "../../sdk/std/testing/required.ts";
// The native desktop runs the same boot policy as the browser (#1496): ⌘
// shortcut hints on a Mac, styled-text links opened through the URL registry,
// and the crash screen on an uncaught fault, whose Escape restarts the session.
import { expect, test } from "bun:test";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { createNativeStorage, startNativeDesktop } from "./desktop.ts";
import type { SessionAction } from "../../sdk/platform/session.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
if (import.meta.main && process.argv[2] === "child") {
  const profile = required(process.argv[3], "scripts/native/boot-policy-gpu.test.ts:15");
  const screenshot = process.argv[4];
  const storage = createNativeStorage(profile);
  storage.local.set("yore.welcome.disabled", "1");
  storage.local.set("yore.yorenet.autoConnect", "0");
  // Cyber sounds on: the window-open cue below must play, not fault.
  storage.local.set("yore.fx.cyber", "1");
  storage.local.set("yore.fx.cyberSounds", "1");
  storage.dispose();
  let ended: SessionAction | null = null;
  const desktop = await startNativeDesktop({
    library: required(library, "scripts/native/boot-policy-gpu.test.ts:26"),
    profile,
    bootUser: "Boot Policy",
    onSessionEnd(action) {
      ended = action;
    },
  });
  const sdl = dlopen(
    parseSdlBuildManifest(
      await readFile(
        join(
          dirname(required(library, "scripts/native/boot-policy-gpu.test.ts:34")),
          "manifest.json",
        ),
        "utf8",
      ),
    ).sdl.path,
    { SDL_PushEvent: { args: [FFIType.ptr], returns: FFIType.bool } },
  );
  const settle = async (frames = 6) => {
    for (let i = 0; i < frames; i++) await Bun.sleep(20);
  };
  const controlIds = () => {
    const ids: string[] = [];
    for (const root of desktop.renderer.host.inputRoots.snapshot().roots)
      desktop.renderer.host.renderer.tree(root.rootId).scene.walk((node) => {
        if (node.state.content.elementId) ids.push(node.state.content.elementId);
      });
    return ids;
  };
  try {
    await desktop.ready;
    const { shortcutPlatform, formatShortcut } = await import("../../sdk/gui/shortcuts.ts");
    assert.equal(shortcutPlatform(), process.platform === "darwin" ? "mac" : "other");
    if (process.platform === "darwin") assert.equal(formatShortcut("mod+shift+z"), "⇧⌘Z");

    // A styled-text link reaches the environment's link service; it opens
    // the app that claims the scheme.
    const { appWindows } = await import("../../sdk/system/apps.ts");
    assert.equal(appWindows("calc").length, 0);
    desktop.renderer.host.environment.services.links.open("calc:");
    for (let i = 0; i < 200 && appWindows("calc").length === 0; i++) await Bun.sleep(25);
    assert.equal(appWindows("calc").length, 1);

    await settle(50);
    // An uncaught fault shows the crash screen (and nothing has faulted yet).
    assert.ok(!controlIds().includes("bsod"));
    setTimeout(() => {
      throw new Error("injected native fault");
    }, 0);
    for (let i = 0; i < 200 && !controlIds().includes("bsod"); i++) await Bun.sleep(25);
    assert.ok(controlIds().includes("bsod"));
    await settle();
    if (screenshot) await writeFile(screenshot, desktop.renderer.screenshot());

    // Escape on the crash screen ends the session for a restart.
    for (const kind of [0x300, 0x301]) {
      const event = new Uint8Array(128),
        view = new DataView(event.buffer);
      view.setUint32(0, kind, true);
      view.setUint32(24, 41, true); // SDL_SCANCODE_ESCAPE
      view.setUint32(28, 0x1b, true); // SDLK_ESCAPE
      view.setUint8(36, kind === 0x300 ? 1 : 0);
      assert.ok(sdl.symbols.SDL_PushEvent(ptr(event)));
    }
    for (let i = 0; i < 200 && !desktop.transition; i++) await Bun.sleep(25);
    await desktop.transition;
    assert.equal(ended, "restart");
  } finally {
    await desktop.dispose();
    await desktop.closed.catch(() => {});
    sdl.close();
  }
  console.log("BOOT_POLICY_OK");
} else {
  test.skipIf(!library || process.env.YORE_SKIA_GPU_TESTS !== "1")(
    "native desktop shows ⌘ hints, opens styled-text links and shows the crash screen",
    async () => {
      const profile = await mkdtemp(join(tmpdir(), "yore-boot-policy-"));
      try {
        const child = Bun.spawn(
          [
            process.execPath,
            import.meta.path,
            "child",
            profile,
            process.env.YORE_BOOT_POLICY_SCREENSHOT ?? "",
          ],
          { stdout: "pipe", stderr: "pipe" },
        );
        const [exit, output, error] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        expect({ exit, error: exit ? error : "" }).toEqual({ exit: 0, error: "" });
        expect(output).toContain("BOOT_POLICY_OK");
        // The fault was reported, not swallowed.
        expect(error).toContain("injected native fault");
      } finally {
        await rm(profile, { recursive: true });
      }
    },
    60_000,
  );
}
