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
  const profile = process.argv[3]!;
  const failing = process.argv[4]!.endsWith("failure");
  const directClose = process.argv[4]!.startsWith("close-");
  const storage = createNativeStorage(profile);
  storage.local.setItem("yore.welcome.disabled", "1");
  storage.local.setItem("yore.saver.disabled", "1");
  storage.local.setItem("yore-muted", "1");
  storage.local.setItem("yore.tts.engine", "sam");
  storage.dispose();
  const desktop = await startNativeDesktop({ library: library!, profile, bootUser: "Text Speech" });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const failure = new Error("Text speech disposal failure");
  let departures = 0;
  let shareStops = 0;
  let disposalCalls = 0;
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
    mock.module("../../sdk/system/speech.ts", () => ({
      ...speech,
      createVoice: () => {
        const voice = createVoice();
        return {
          ...voice,
          async dispose() {
            disposalCalls++;
            entered.resolve();
            await release.promise;
            await voice.dispose();
            if (failing) throw failure;
          },
        };
      },
    }));
    const share = await import("../../apps/text/share.ts");
    const stopActiveSession = share.stopActiveSession;
    const stopSharing = share.stopSharing;
    mock.module("../../apps/text/share.ts", () => ({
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
    await win.whenReady();
    const { titleMenuItems } = await import("../../sdk/system/documents.ts");
    const item = (await titleMenuItems(win)).find(
      (item) => "label" in item && item.label === "Speak",
    );
    assert.ok(item && "action" in item && item.action);
    const spoken = Promise.resolve(item.action());
    const deadline = performance.now() + 5000;
    while (!desktop.audio.queuedBytes && performance.now() < deadline) await Bun.sleep(10);
    assert.ok(desktop.audio.queuedBytes > 0, "Text Speak action must start real SDL playback");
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
        .find((window) => window.instanceKey() === other.id);
      assert.ok(otherWin);
      await otherWin.whenReady();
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
    release.resolve();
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
    release.resolve();
    await disposeDesktop();
  }
  assert.equal(desktop.renderer.native.resources, 0);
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
