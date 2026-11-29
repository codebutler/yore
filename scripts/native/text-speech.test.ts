import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { expect, test, mock } from "bun:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
// Conditional GPU/audio coverage. Menu invocation and retirement are controlled;
// this does not claim physical keyboard input or listening acceptance.
const gpuTest = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

if (import.meta.main && process.argv[2] === "child") {
  const { startNativeDesktop, createNativeStorage } = await import("./desktop.ts");
  const profile = required(process.argv[3], "scripts/native/text-speech.test.ts:14");
  const failing = required(process.argv[4], "scripts/native/text-speech.test.ts:15").endsWith(
    "failure",
  );
  const directClose = required(process.argv[4], "scripts/native/text-speech.test.ts:16").startsWith(
    "close-",
  );
  const storage = createNativeStorage(profile);
  storage.local.set("yore.welcome.disabled", "1");
  storage.local.set("yore.saver.disabled", "1");
  storage.local.set("yore-muted", "1");
  storage.local.set("yore.tts.engine", "sam");
  storage.dispose();
  const desktop = await startNativeDesktop({
    library: required(library, "scripts/native/text-speech.test.ts:23"),
    profile,
    bootUser: "Text Speech",
  });
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const failure = new Error("Text speech disposal failure");
  let departures = 0;
  let shareStops = 0;
  let disposalCalls = 0;
  const selectedEngines: string[] = [];
  const disposeDesktop = async () => {
    try {
      await desktop.dispose();
    } catch (error) {
      const failures = (value: unknown): unknown[] =>
        value instanceof AggregateError ? value.errors.flatMap(failures) : [value];
      const errors = failures(error);
      if (!failing || !errors.length || errors.some((value) => value !== failure)) throw error;
    }
  };
  try {
    await desktop.ready;
    // Isolated child process: only Text's acquired voice has controlled disposal.
    // Synthesis, SDL playback, the document window and app quit remain real.
    const speech = await import("../../sdk/system/speech.ts");
    const createVoice = speech.createVoice;
    await mock.module("../../sdk/system/speech.ts", () => ({
      ...speech,
      createVoice: () => {
        const voice = createVoice();
        return new Proxy(voice, {
          get(target, key) {
            if (key === "dispose")
              return async () => {
                disposalCalls++;
                entered.resolve(undefined);
                await release.promise;
                target.dispose();
                await Promise.resolve();
                if (failing) throw failure;
              };
            const value: unknown = Reflect.get(target, key, target);
            if (typeof value !== "function") return value;
            const bound: unknown = value.bind(target);
            return bound;
          },
          set(target, key, value: unknown) {
            if (key === "voice") {
              if (typeof value !== "string") throw new TypeError("Voice id must be a string");
              selectedEngines.push(value);
            }
            return Reflect.set(target, key, value, target);
          },
        });
      },
    }));
    const share = await import("../../apps/text/share.ts");
    const stopActiveSession = share.stopActiveSession;
    const stopSharing = share.stopSharing;
    await mock.module("../../apps/text/share.ts", () => ({
      ...share,
      async stopSharing(...args: Parameters<typeof stopSharing>) {
        shareStops++;
        await stopSharing(...args);
      },
      async stopActiveSession() {
        departures++;
        await stopActiveSession();
      },
    }));
    const files = await import("../../sdk/system/files.ts");
    const path = "/Home/Documents/Speech retirement.txt";
    const body = "Text owns this voice until its workers and audio have retired.";
    const saved = await files.write(path, { type: "txt", creator: "text", body });
    await desktop.owner.runtime.openApp("text", path);
    const win = desktop.owner.windows.windows().find((window) => window.app() === "text");
    assert.ok(win);
    await widgetKernel(win).whenReady();
    const { titleMenuItems } = await import("./text-document-menu-test.ts");
    const voiceOptions = async () => {
      const menu = (await titleMenuItems(win)).find(
        (item) => "label" in item && item.label === "Voice",
      );
      assert.ok(menu && "items" in menu && Array.isArray(menu.items));
      return menu.items;
    };
    const elf = (await voiceOptions()).find((item) => "label" in item && item.label === "Elf");
    assert.ok(elf && "action" in elf && elf.action);
    await elf.action();
    assert.equal(speech.preferredVoice(), "sam-elf");
    const checked = (await voiceOptions()).filter((item) => "current" in item && item.current);
    assert.equal(checked.length, 1);
    assert.ok(
      "label" in required(checked[0], "scripts/native/text-speech.test.ts:107") &&
        checked[0].label === "Elf",
    );
    const item = (await titleMenuItems(win)).find(
      (item) => "label" in item && item.label === "Speak",
    );
    assert.ok(item && "action" in item && item.action);
    const spoken = Promise.resolve(item.action());
    const deadline = performance.now() + 5000;
    while (!desktop.audio.queuedBytes && performance.now() < deadline) await Bun.sleep(10);
    assert.ok(desktop.audio.queuedBytes > 0, "Text Speak action must start real SDL playback");
    assert.deepEqual(selectedEngines, ["sam-elf"]);
    const { closeWindow } = await import("../../sdk/system/windows.ts");
    const otherWindow = process.argv[4] === "other-window";
    if (otherWindow) {
      const otherPath = "/Home/Documents/Other speech document.txt";
      const other = await files.write(otherPath, {
        type: "txt",
        creator: "text",
        body: "Other window",
      });
      await desktop.owner.runtime.openApp("text", otherPath);
      const otherWin = desktop.owner.windows
        .windows()
        .find((window) => windowSystem(window).instanceKey() === other.id);
      assert.ok(otherWin);
      await widgetKernel(otherWin).whenReady();
      assert.equal(await closeWindow(otherWin), true);
      assert.equal(
        disposalCalls,
        0,
        "closing another document must not dispose the speaking window's voice",
      );
      assert.equal(win.isClosed(), false);
    }
    let settled = false;
    const quit = directClose ? closeWindow(win) : desktop.owner.runtime.quitApp("text");
    const result = quit.then(
      () => {
        settled = true;
        return { error: undefined };
      },
      (error: unknown) => {
        settled = true;
        return { error };
      },
    );
    await entered.promise;
    await Bun.sleep(20);
    assert.equal(settled, false, "Text quit must await its pending voice disposal");
    assert.equal(departures, 0);
    release.resolve(undefined);
    const outcome = await result;
    assert.equal(outcome.error, failing ? failure : undefined);
    assert.equal(disposalCalls, 1);
    assert.equal(
      shareStops,
      otherWindow ? 2 : 1,
      "window sharing must retire even when speech disposal fails",
    );
    if (failing) assert.equal(win.isClosed(), false, "failed cleanup must not commit window close");
    if (!directClose && !failing) assert.equal(departures, 1);
    await spoken;
    assert.equal(desktop.audio.resources, 0);
    const reopened = await files.read(path);
    assert.equal(reopened.id, saved.id);
    assert.equal(reopened.body, body);
  } finally {
    release.resolve(undefined);
    await disposeDesktop();
  }
  assert.equal(desktop.renderer.native.resources, 0);
  const persisted = createNativeStorage(profile);
  try {
    assert.equal(persisted.local.get("yore.tts.engine"), "sam-elf");
  } finally {
    persisted.dispose();
  }
  console.log(JSON.stringify({ failing, resources: 0 }));
} else {
  gpuTest(
    "native Text Speak close and quit await disposal and preserve failures after other cleanup",
    async () => {
      const profile = await mkdtemp(join(tmpdir(), "yore-native-text-speech-"));
      try {
        for (const phase of [
          "success",
          "failure",
          "close-success",
          "close-failure",
          "other-window",
        ]) {
          const child = Bun.spawn([process.execPath, import.meta.path, "child", profile, phase], {
            env: process.env,
            stdout: "pipe",
            stderr: "pipe",
          });
          const [status, stdout, stderr] = await Promise.all([
            child.exited,
            new Response(child.stdout).text(),
            new Response(child.stderr).text(),
          ]);
          expect({ status, stderr: status ? stderr : "", stdout: status ? stdout : "" }).toEqual({
            status: 0,
            stderr: "",
            stdout: "",
          });
          expect(stdout).toContain('"resources":0');
        }
      } finally {
        await rm(profile, { recursive: true, force: true });
      }
    },
    30_000,
  );
}
