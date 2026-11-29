import { parseSdlBuildManifest } from "./sdl-build-manifest.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { createNativeStorage, startNativeDesktop } from "./desktop.ts";
const library = process.env.YORE_SKIA_FFI_LIBRARY;
if (import.meta.main && process.argv[2] === "child") {
  const profile = required(process.argv[3], "scripts/native/audio-files.test.ts:10");
  const storage = createNativeStorage(profile);
  storage.local.set("yore.welcome.disabled", "1");
  storage.local.set("yore.saver.disabled", "1");
  storage.local.set("yore-muted", "1");
  storage.dispose();
  const desktop = await startNativeDesktop({
    library: required(library, "scripts/native/audio-files.test.ts:17"),
    profile,
    bootUser: "Amp Test",
    width: 1280,
    height: 720,
  });
  async function until(check: () => boolean, message: string) {
    const deadline = performance.now() + 5000;
    while (!check() && performance.now() < deadline) await Bun.sleep(10);
    assert.ok(check(), message);
  }
  try {
    await desktop.ready;
    const { write } = await import("../../sdk/system/files.ts");
    const { loadAppModule, killApp } = await import("../../sdk/system/apps.ts");
    const entry = await write("/Home/Music/Audio Test.mp3", {
      type: "music",
      kind: "audio",
      title: "Audio Test",
      blob: new Blob(
        [
          await readFile(
            new URL("../../vendor/tuxracer/assets/music/winning.mp3", import.meta.url),
          ),
        ],
        { type: "audio/mpeg" },
      ),
    });
    const app = await loadAppModule("amp");
    if (!app.openFile) throw new Error("Amp has no openFile handler");
    await app.openFile(entry);
    await until(
      () => desktop.audio.queuedBytes > 0,
      "Amp must feed decoded file PCM to actual output",
    );
    assert.ok(desktop.audio.gains.every((gain) => gain === 0));
    await Bun.sleep(600);
    for (const root of desktop.renderer.host.inputRoots.snapshot().roots) {
      const tree = desktop.renderer.host.renderer.tree(root.rootId);
      tree.scene.walk((node) => {
        if (node.state.content.text === "/ 0:15") {
          const item = tree.layout.get(node.id);
          const natural = tree.target.text.measure(
            required(item.text, "scripts/native/audio-files.test.ts:59"),
            required(item.paint.typography, "scripts/native/audio-files.test.ts:59"),
          );
          assert.ok(
            item.rect.width + 0.001 >= natural.width,
            "Complete duration must fit on one line",
          );
        }
      });
    }
    const sdl = dlopen(
      parseSdlBuildManifest(
        await readFile(
          join(
            dirname(required(library, "scripts/native/audio-files.test.ts:68")),
            "manifest.json",
          ),
          "utf8",
        ),
      ).sdl.path,
      { SDL_PushEvent: { args: [FFIType.ptr], returns: FFIType.bool } },
    );
    try {
      async function click(label: string, fraction = 0.5) {
        let rect: { left: number; top: number; width: number; height: number } | undefined;
        for (const root of desktop.renderer.host.inputRoots.snapshot().roots) {
          const tree = desktop.renderer.host.renderer.tree(root.rootId);
          tree.scene.walk((node) => {
            if (node.state.semantics.label === label || node.state.content.tooltip === label) {
              const r = tree.rect(node.id);
              if (r.width > 0 && r.height > 0) rect = r;
            }
          });
        }
        assert.ok(rect, `Missing ${label}`);
        for (const down of [true, false]) {
          const event = new Uint8Array(128),
            view = new DataView(event.buffer);
          view.setUint32(0, down ? 0x401 : 0x402, true);
          view.setUint8(24, 1);
          view.setUint8(25, +down);
          view.setFloat32(28, rect.left + rect.width * fraction, true);
          view.setFloat32(32, rect.top + rect.height / 2, true);
          assert.ok(sdl.symbols.SDL_PushEvent(ptr(event)));
        }
        await Bun.sleep(100);
      }
      if (process.env.YORE_NATIVE_AUDIO_FILES_SCREENSHOT)
        await writeFile(
          process.env.YORE_NATIVE_AUDIO_FILES_SCREENSHOT,
          desktop.renderer.screenshot(),
        );
      await click("Repeat: off");
      await click("Repeat: all");
      await click("Track position", 0.99);
      await Bun.sleep(1200);
      assert.ok(desktop.audio.queuedBytes > 0, "Repeat-one must restart recorded audio after EOF");
      await click("Pause");
      assert.equal(desktop.audio.resources, 0);
      await click("Play");
      await until(() => desktop.audio.queuedBytes > 0, "Resume must restart audio");
      await click("Stop");
      assert.equal(desktop.audio.resources, 0);
      await click("Play");
      await until(() => desktop.audio.queuedBytes > 0, "Play after Stop must restart audio");
      const invalid = await write("/Home/Music/Invalid.wav", {
        type: "music",
        kind: "audio",
        title: "Invalid audio",
        blob: new Blob([new Uint8Array(32)], { type: "audio/wav" }),
      });
      await app.openFile(invalid);
      assert.equal(desktop.audio.resources, 0);
      await app.openFile(entry);
      await until(
        () => desktop.audio.queuedBytes > 0,
        "Playback must recover after an invalid file",
      );
      {
        killApp("amp");
        await Promise.resolve();
      }
      assert.equal(desktop.audio.resources, 0);
    } finally {
      sdl.close();
    }
    // Exercise the same media contract directly for precise seek/completion assertions.
    const { createAudioMedia } = await import("../../sdk/platform/media.ts");
    const media = createAudioMedia();
    const errors: unknown[] = [];
    media.onError((error) => errors.push(error));
    let ended = 0;
    media.onEnded(() => ended++);
    media.source("blog/assets/2026-10-05-one-speech-pipeline/sam.wav");
    await media.play();
    await until(() => desktop.audio.queuedBytes > 0, "Checkout-relative WAV source must play");
    await until(() => media.currentTime > 0.05, "Output must consume frames");
    media.pause();
    const paused = media.currentTime;
    await Bun.sleep(100);
    assert.equal(media.currentTime, paused);
    assert.equal(desktop.audio.resources, 0);
    media.seek(1);
    assert.equal(media.currentTime, 1);
    await media.play();
    await until(() => media.currentTime > 1.02, "Resume must seek decoder to paused frame");
    media.seek(media.duration - 0.1);
    await until(() => ended === 1, "EOF must follow queued audio draining");
    assert.equal(media.currentTime, media.duration);
    assert.equal(desktop.audio.resources, 0);
    assert.deepEqual(errors, []);
    await media.dispose();
    // Leave an opening decoder to the shared desktop session owner.
    const pending = createAudioMedia();
    pending.source("vendor/tuxracer/assets/music/winning.mp3");
    const cancelled = pending.play().catch((error: unknown) => error);
    await desktop.dispose();
    const cancellation = await cancelled;
    assert.ok(cancellation instanceof Error);
    assert.equal(cancellation.name, "AbortError");
  } finally {
    await desktop.dispose();
  }
  assert.equal(desktop.audio.resources, 0);
  assert.equal(desktop.renderer.native.resources, 0);
  const restarted = await startNativeDesktop({
    library: required(library, "scripts/native/audio-files.test.ts:170"),
    profile,
    bootUser: "Amp Test",
    width: 1280,
    height: 720,
  });
  try {
    await restarted.ready;
    const { createAudioMedia } = await import("../../sdk/platform/media.ts");
    const media = createAudioMedia();
    media.source("blog/assets/2026-10-05-one-speech-pipeline/sam.wav");
    await media.play();
    await until(
      () => restarted.audio.queuedBytes > 0,
      "Second session must acquire its own media/output bindings",
    );
    await media.dispose();
    assert.equal(restarted.audio.resources, 0);
  } finally {
    await restarted.dispose();
  }
  assert.equal(restarted.renderer.native.resources, 0);
  console.log("AUDIO_FILES_CLOSED");
} else {
  test.skipIf(!library || process.env.YORE_SKIA_GPU_TESTS !== "1")(
    "real Amp file transport and natural desktop shutdown",
    async () => {
      const profile = await mkdtemp(join(tmpdir(), "yore-audio-files-"));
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
        expect(output).toContain("AUDIO_FILES_CLOSED");
      } finally {
        await rm(profile, { recursive: true });
      }
    },
    60_000,
  );
}
