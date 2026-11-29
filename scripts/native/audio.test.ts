import { parseSdlBuildManifest } from "./sdl-build-manifest.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createNativeStorage, startNativeDesktop } from "./desktop.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
if (import.meta.main && process.argv[2] === "child") {
  const profile = required(process.argv[3], "scripts/native/audio.test.ts:13");
  const storage = createNativeStorage(profile);
  storage.local.set("yore.welcome.disabled", "1");
  storage.local.set("yore.saver.disabled", "1");
  storage.local.set("yore-volume", "0.2");
  storage.local.set("yore-muted", "1");
  storage.dispose();
  let oldPlayer: { play(rate: number, channels: Float32Array<ArrayBuffer>[]): void } | undefined;
  for (let iteration = 0; iteration < 2; iteration++) {
    const desktop = await startNativeDesktop({
      library: required(library, "scripts/native/audio.test.ts:23"),
      profile,
      bootUser: "Audio Test",
    });
    const readGains = (): readonly number[] => desktop.audio.gains;
    try {
      await desktop.ready;
      const policy = await import("../../sdk/system/audio.ts");
      const { createPcmPlayer, createPcmStream, playSystemTone } =
        await import("../../sdk/platform/audio.ts");
      assert.equal(policy.isMuted(), true);
      assert.equal(policy.getMasterVolume(), iteration ? 0.15 : 0.2);
      if (oldPlayer)
        assert.throws(() => {
          required(oldPlayer, "scripts/native/audio.test.ts:34").play(48000, [
            new Float32Array([0]),
          ]);
        });
      const a = createPcmPlayer(),
        b = createPcmStream();
      oldPlayer = a;
      const pcm = Float32Array.from(
        { length: 48000 },
        (_, i) => 0.01 * Math.sin((i * 2 * Math.PI * 220) / 48000),
      );
      a.play(48000, [pcm]);
      b.play(44100, [new Float32Array(44100)]);
      assert.ok(desktop.audio.queuedBytes > 0);
      assert.ok(readGains().every((x) => x === 0));
      policy.setMuted(false);
      policy.setMasterVolume(0.15);
      assert.ok(readGains().every((x) => Math.abs(x - 0.15) < 0.00001));
      const before = desktop.audio.queuedBytes;
      await Bun.sleep(150);
      assert.ok(desktop.audio.queuedBytes < before, "actual output device must consume queued PCM");
      policy.setMuted(true);
      assert.ok(readGains().every((x) => x === 0));
      b.close();
      b.close();
      playSystemTone({
        frequency: 440,
        duration: 0.1,
        waveform: "triangle",
        volume: 0.05,
        decay: 0.1,
      });
      const deadline = performance.now() + 3000;
      while (desktop.audio.resources > 1 && performance.now() < deadline) await Bun.sleep(10);
      assert.equal(
        desktop.audio.resources,
        1,
        "system tones release their exact owners after draining",
      );
      if (iteration === 0) {
        const sdl = dlopen(
          parseSdlBuildManifest(
            await readFile(
              join(dirname(required(library, "scripts/native/audio.test.ts:72")), "manifest.json"),
              "utf8",
            ),
          ).sdl.path,
          {
            SDL_PushEvent: { args: [FFIType.ptr], returns: FFIType.bool },
          },
        );
        try {
          let volume: { left: number; top: number; width: number; height: number } | undefined;
          for (const root of desktop.renderer.host.inputRoots.snapshot().roots) {
            const tree = desktop.renderer.host.renderer.tree(root.rootId);
            tree.scene.walk((node) => {
              if (node.state.semantics.label === "Volume") volume = tree.rect(node.id);
            });
          }
          assert.ok(volume);
          function click(
            rect: { left: number; top: number; width: number; height: number },
            button = 1,
          ) {
            for (const down of [true, false]) {
              const event = new Uint8Array(128),
                view = new DataView(event.buffer);
              view.setUint32(0, down ? 0x401 : 0x402, true);
              view.setUint8(24, button);
              view.setUint8(25, +down);
              view.setFloat32(28, rect.left + rect.width / 2, true);
              view.setFloat32(32, rect.top + rect.height / 2, true);
              assert.ok(sdl.symbols.SDL_PushEvent(ptr(event)));
            }
          }
          const rootsBefore = desktop.renderer.host.inputRoots.snapshot().roots.length;
          click(volume);
          await Bun.sleep(250);
          assert.ok(
            desktop.renderer.host.inputRoots.snapshot().roots.length > rootsBefore,
            "volume flyout opens",
          );
          if (process.env.YORE_NATIVE_AUDIO_SCREENSHOT)
            await writeFile(
              process.env.YORE_NATIVE_AUDIO_SCREENSHOT,
              desktop.renderer.screenshot(),
            );
          click(volume, 3);
          await Bun.sleep(200);
          let unmute: typeof volume | undefined;
          for (const root of desktop.renderer.host.inputRoots.snapshot().roots) {
            const tree = desktop.renderer.host.renderer.tree(root.rootId);
            tree.scene.walk((node) => {
              if (node.state.content.text === "Unmute") unmute = tree.rect(node.id);
            });
          }
          const readUnmute = (): typeof volume | undefined => unmute;
          const unmuteButton = readUnmute();
          assert.ok(unmuteButton, "native volume menu exposes Unmute");
          click(unmuteButton);
          await Bun.sleep(100);
          assert.equal(policy.isMuted(), false);
          assert.ok(readGains().every((x) => Math.abs(x - 0.15) < 0.00001));
          policy.setMuted(true);
        } finally {
          sdl.close();
        }
      }
    } finally {
      await desktop.dispose();
      await desktop.closed;
      assert.equal(desktop.audio.resources, 0);
      assert.equal(desktop.renderer.native.resources, 0);
    }
  }
  console.log("AUDIO_CLOSED");
} else {
  test.skipIf(!library || process.env.YORE_SKIA_GPU_TESTS !== "1")(
    "native shared audio gain, PCM output and repeated session teardown",
    async () => {
      const profile = await mkdtemp(join(tmpdir(), "yore-audio-test-"));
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
        expect(output).toContain("AUDIO_CLOSED");
      } finally {
        await rm(profile, { recursive: true });
      }
    },
    60_000,
  );
}

if (!(import.meta.main && process.argv[2] === "child"))
  test.skipIf(!library)(
    "SDL converts queued PCM with live gain and mute before consumption",
    async () => {
      const manifest = parseSdlBuildManifest(
        await readFile(
          join(dirname(required(library, "scripts/native/audio.test.ts:169")), "manifest.json"),
          "utf8",
        ),
      );
      const sdl = dlopen(manifest.sdl.path, {
        SDL_CreateAudioStream: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
        SDL_DestroyAudioStream: { args: [FFIType.ptr], returns: FFIType.void },
        SDL_SetAudioStreamGain: { args: [FFIType.ptr, FFIType.f32], returns: FFIType.bool },
        SDL_PutAudioStreamData: {
          args: [FFIType.ptr, FFIType.ptr, FFIType.i32],
          returns: FFIType.bool,
        },
        SDL_GetAudioStreamData: {
          args: [FFIType.ptr, FFIType.ptr, FFIType.i32],
          returns: FFIType.i32,
        },
        SDL_FlushAudioStream: { args: [FFIType.ptr], returns: FFIType.bool },
      });
      const spec = new Int32Array([0x8120, 2, 48000]);
      const stream = sdl.symbols.SDL_CreateAudioStream(ptr(spec), ptr(spec));
      expect(stream).toBeTruthy();
      try {
        const input = new Float32Array([0.8, -0.4, 0.2, -0.6]),
          output = new Float32Array(4);
        for (const gain of [0.5, 0, 1]) {
          expect(sdl.symbols.SDL_PutAudioStreamData(stream, ptr(input), input.byteLength)).toBe(
            true,
          );
          expect(sdl.symbols.SDL_SetAudioStreamGain(stream, gain)).toBe(true);
          expect(sdl.symbols.SDL_FlushAudioStream(stream)).toBe(true);
          expect(sdl.symbols.SDL_GetAudioStreamData(stream, ptr(output), output.byteLength)).toBe(
            output.byteLength,
          );
          for (let i = 0; i < 4; i++) expect(output[i]).toBeCloseTo(input[i] * gain, 6);
        }
      } finally {
        if (stream) sdl.symbols.SDL_DestroyAudioStream(stream);
        sdl.close();
      }
    },
  );
