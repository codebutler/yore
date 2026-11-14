import { parseSdlBuildManifest } from "./sdl-build-manifest.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { dirname } from "node:path";
import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createNativeStorage, startNativeDesktop } from "./desktop.ts";
const library = process.env.YORE_SKIA_FFI_LIBRARY;
if (import.meta.main && process.argv[2] === "child") {
  const profile = required(process.argv[3], "scripts/native/speech.test.ts:11");
  const storage = createNativeStorage(profile);
  storage.local.set("yore.welcome.disabled", "1");
  storage.local.set("yore.saver.disabled", "1");
  storage.local.set("yore-muted", "1");
  storage.dispose();
  const { createVoice } = await import("../../sdk/system/speech.ts");
  for (let i = 0; i < 2; i++) {
    const desktop = await startNativeDesktop({
      library: required(library, "scripts/native/speech.test.ts:20"),
      profile,
      bootUser: "Speech Test",
    });
    try {
      await desktop.ready;
      if (i === 0) {
        const { openApp, killApp } = await import("../../sdk/system/apps.ts");
        await openApp("settings-speech");
        await Bun.sleep(600);
        if (process.env.YORE_NATIVE_SPEECH_SCREENSHOT)
          await writeFile(process.env.YORE_NATIVE_SPEECH_SCREENSHOT, desktop.renderer.screenshot());
        let rect: { left: number; top: number; width: number; height: number } | undefined;
        for (const root of desktop.renderer.host.inputRoots.snapshot().roots) {
          const tree = desktop.renderer.host.renderer.tree(root.rootId);
          tree.scene.walk((node) => {
            if (node.state.semantics.label === "Test speech") {
              const candidate = tree.rect(node.id);
              if (candidate.width > 0 && candidate.height > 0) rect = candidate;
            }
          });
        }
        assert.ok(rect);
        const sdl = dlopen(
          parseSdlBuildManifest(
            await readFile(
              join(dirname(required(library, "scripts/native/speech.test.ts:44")), "manifest.json"),
              "utf8",
            ),
          ).sdl.path,
          {
            SDL_PushEvent: { args: [FFIType.ptr], returns: FFIType.bool },
          },
        );
        try {
          for (const down of [true, false]) {
            const event = new Uint8Array(128),
              view = new DataView(event.buffer);
            view.setUint32(0, down ? 0x401 : 0x402, true);
            view.setUint8(24, 1);
            view.setUint8(25, +down);
            view.setFloat32(28, rect.left + rect.width / 2, true);
            view.setFloat32(32, rect.top + rect.height / 2, true);
            assert.ok(sdl.symbols.SDL_PushEvent(ptr(event)));
          }
          const deadline = performance.now() + 5000;
          while (!desktop.audio.queuedBytes && performance.now() < deadline) await Bun.sleep(10);
          assert.ok(desktop.audio.queuedBytes > 0, "shared Test speech button starts playback");
        } finally {
          sdl.close();
        }
        {
          killApp("settings-speech");
          await Promise.resolve();
        }
        assert.equal(desktop.audio.resources, 0);
      }
      const voice = createVoice();
      voice.voice = "sam";
      let began = false;
      let stopOnStart = false;
      voice.onStart(() => {
        if (stopOnStart) {
          voice.stop();
          return;
        }
        began = true;
        assert.ok(desktop.audio.queuedBytes > 0);
        assert.ok(desktop.audio.gains.every((gain) => gain === 0));
        assert.ok(Array.isArray(voice.waveform()));
      });
      assert.equal(await voice.speak("Hello from Yore."), true);
      assert.ok(began);
      assert.equal(desktop.audio.resources, 0);
      voice.voice = "dectalk";
      voice.rate = 0.5;
      stopOnStart = true;
      const stopped = voice.speak("Stop this speech.");
      assert.equal(await stopped, false);
      assert.equal(desktop.audio.resources, 0);
      // Deliberately leave pending synthesis to the shared desktop session owner.
      voice.voice = "flite";
      const pending = voice.speak("Shutdown while loading.");
      await desktop.dispose();
      assert.equal(await pending, false);
      await assert.rejects(voice.speak("late"), /disposed/);
    } finally {
      await desktop.dispose();
      assert.equal(desktop.audio.resources, 0);
      assert.equal(desktop.renderer.native.resources, 0);
    }
  }
  console.log("SPEECH_CLOSED");
} else {
  test.skipIf(!library || process.env.YORE_SKIA_GPU_TESTS !== "1")(
    "shared native speech playback, cancellation and repeated shutdown",
    async () => {
      const profile = await mkdtemp(join(tmpdir(), "yore-speech-"));
      try {
        const child = Bun.spawn([process.execPath, import.meta.path, "child", profile], {
          stdout: "pipe",
          stderr: "pipe",
        });
        const [exit, output, error] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        expect({ exit, error: exit ? error : "" }).toEqual({ exit: 0, error: "" });
        expect(output).toContain("SPEECH_CLOSED");
      } finally {
        await rm(profile, { recursive: true });
      }
    },
    60_000,
  );
}
