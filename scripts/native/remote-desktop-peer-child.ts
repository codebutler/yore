#!/usr/bin/env bun
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
/** One native desktop process in the native↔native Remote Desktop journey. */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GUI, TEXT_INPUT, startPageJourney } from "./page-journey.ts";
import { createNativeStorage } from "./desktop.ts";
import type { NativeTrace } from "./desktop.ts";
import type { RemoteDesktopDirectory } from "../../sdk/net/remote-desktop.ts";

const role = process.argv[2];
const library = process.env.YORE_SKIA_FFI_LIBRARY;
const coordinateFile = process.env.YORE_RD_PAIR_COORD_FILE;
const phaseFile = process.env.YORE_RD_NETWORK_PHASE_FILE;
const soakMs = Number(process.env.YORE_RD_SOAK_MS ?? 0);
const soakSampleMs = Number(process.env.YORE_RD_SOAK_SAMPLE_MS ?? 5 * 60_000);
const soakMaxRssMb = Number(process.env.YORE_RD_SOAK_MAX_RSS_MB ?? 3072);
const protectedControls = process.env.YORE_RD_PROTECTED_CONTROLS === "1";
const guestInput = process.env.YORE_RD_GUEST_INPUT === "1";
const nativeTrace = process.env.YORE_RD_NATIVE_TRACE === "1";
if ((role !== "host" && role !== "client") || !library || !coordinateFile)
  throw new Error("Usage: YORE_SKIA_FFI_LIBRARY=… bun remote-desktop-peer-child.ts host|client");
if (!Number.isSafeInteger(soakMs) || soakMs < 0 || soakMs > 40 * 60_000)
  throw new Error("YORE_RD_SOAK_MS must be between 0 and 40 minutes");
if (!Number.isSafeInteger(soakSampleMs) || soakSampleMs < 1000 || soakSampleMs > 40 * 60_000)
  throw new Error("YORE_RD_SOAK_SAMPLE_MS must be between one second and 40 minutes");
if (!Number.isFinite(soakMaxRssMb) || soakMaxRssMb < 256)
  throw new Error("YORE_RD_SOAK_MAX_RSS_MB must be at least 256");
if (protectedControls && soakMs)
  throw new Error("YORE_RD_PROTECTED_CONTROLS runs without the Page-editor soak");
if (guestInput && soakMs) throw new Error("YORE_RD_GUEST_INPUT runs without the Page-editor soak");

function soakSample(elapsedMs: number, extra: Record<string, number | Record<string, number>>) {
  if (process.env.YORE_RD_SOAK_FORCE_GC === "1") Bun.gc(true);
  const memory = process.memoryUsage();
  return {
    elapsedMs,
    rssMb: Math.round((memory.rss / 1024 / 1024) * 10) / 10,
    heapMb: Math.round((memory.heapUsed / 1024 / 1024) * 10) / 10,
    ...extra,
  };
}

const profile = await mkdtemp(join(tmpdir(), `yore-rd-native-${role}-`));
const captureDurations = new Map<string, number[]>();
const longNativeOperations = new Map<string, number>();
const recordTrace = (record: NativeTrace) => {
  if (typeof record.duration !== "number") return;
  if (record.kind.startsWith("remote-capture-")) {
    const values = captureDurations.get(record.kind) ?? [];
    values.push(record.duration);
    captureDurations.set(record.kind, values);
  } else if (record.kind === "native-operation" && record.duration > 50) {
    const operation = String(record.operation);
    longNativeOperations.set(operation, (longNativeOperations.get(operation) ?? 0) + 1);
  }
};
const traceSummary = () => ({
  capture: Object.fromEntries(
    [...captureDurations].map(([kind, values]) => {
      const sorted = values.toSorted((a, b) => a - b);
      return [
        kind,
        {
          count: sorted.length,
          medianMs: sorted[Math.floor((sorted.length - 1) * 0.5)],
          p95Ms: sorted[Math.floor((sorted.length - 1) * 0.95)],
          maxMs: sorted.at(-1),
          over50Ms: sorted.filter((duration) => duration > 50).length,
        },
      ];
    }),
  ),
  longNativeOperations: Object.fromEntries(longNativeOperations),
});
const preferences = createNativeStorage(profile);
preferences.local.set("yore.saver.disabled", "1");
preferences.local.set("yore.welcome.disabled", "1");
if (process.env.YORE_RD_FRAMES_DEBUG === "1")
  preferences.local.set("yore.remoteDesktop.framesDebug", "1");
preferences.dispose();
const journey = await startPageJourney(library, `remote-desktop-${role}`, {
  profile,
  trace: role === "host" && nativeTrace ? recordTrace : undefined,
});
let directory: RemoteDesktopDirectory | null = null;
try {
  if (role === "host") {
    const { remoteDesktopEnabled, setRemoteDesktopEnabled } =
      await import("../../sdk/system/remote-desktop.ts");
    setRemoteDesktopEnabled(true);
    console.log("READY host");
    await journey.until(
      "native viewer consent",
      () => !!journey.find((content) => content.text === "Allow viewing")?.rect,
      30_000,
    );
    const button = requiredFixtureValue(
      requiredFixtureValue(
        journey.find((content) => content.text === "Allow viewing"),
        'Expected fixture value: journey.find((content) => content.text === "Allow viewing")',
      ).rect,
      'Expected fixture value: journey.find((content) => content.text === "Allow viewing")!.rect',
    );
    const x = button.left + button.width / 2;
    const y = button.top + button.height / 2;
    for (const type of [0x400, 0x401, 0x402] as const) journey.mouse(type, x, y);
    if (process.env.YORE_RD_LATENCY_PROBE === "1")
      await Bun.write(`${coordinateFile}.approved-ns`, process.hrtime.bigint().toString());
    console.log("APPROVED host");
    const home = journey.find((content) => content.text === "Home")?.rect;
    if (!home) throw new Error("Native host did not mount the Home icon");
    await Bun.write(
      coordinateFile,
      JSON.stringify({ x: home.left + home.width / 2, y: home.top + home.height / 2 }),
    );
    await journey.until(
      "native control consent",
      () => !!journey.find((content) => content.text === "Allow control")?.rect,
      30_000,
    );
    const control = requiredFixtureValue(
      requiredFixtureValue(
        journey.find((content) => content.text === "Allow control"),
        'Expected fixture value: journey.find((content) => content.text === "Allow control")',
      ).rect,
      'Expected fixture value: journey.find((content) => content.text === "Allow control")!.rect',
    );
    const controlX = control.left + control.width / 2;
    const controlY = control.top + control.height / 2;
    for (const type of [0x400, 0x401, 0x402] as const) journey.mouse(type, controlX, controlY);
    await journey.until(
      "native control consent close",
      () => !journey.find((content) => content.text === "Allow control"),
      10_000,
    );
    // The native dialog can finish its visual retirement after its text
    // disappears. Do not aim a remote double-click through that last frame.
    await Bun.sleep(500);
    const windowsBefore = journey.trees().length;
    await Bun.write(`${coordinateFile}.control-ready`, "1");
    await journey.until("remote Home launch", () => journey.trees().length > windowsBefore, 30_000);
    await Bun.write(`${coordinateFile}.opened`, "1");
    console.log("CONTROLLED host Home launched");
    await journey.openPage("/Home/Documents/Remote Native.page", "<p></p>");
    const caret = await journey.pointAt(0);
    await Bun.write(`${coordinateFile}.editor`, JSON.stringify(caret));
    await journey.until(
      "remote native text",
      () => journey.read("read-html") === "<p>native 日本</p>",
      30_000,
    );
    await Bun.write(`${coordinateFile}.text`, "1");
    console.log("CONTROLLED host Page text inserted");
    await journey.until(
      "remote native selection",
      () => journey.read("read-selected-text") === "日本",
      30_000,
    );
    await Bun.write(`${coordinateFile}.selection`, "1");
    console.log("CONTROLLED host Page Japanese text selected");
    await journey.until(
      "remote native undo",
      () => journey.read("read-html") === "<p></p>",
      30_000,
    );
    await Bun.write(`${coordinateFile}.undo`, "1");
    console.log("CONTROLLED host Page undo completed");
    await journey.until(
      "remote native preedit",
      () => journey.desktop.renderer.host.renderer.editingTarget()?.composing === true,
      10_000,
    );
    await Bun.write(`${coordinateFile}.preedit`, "1");
    await journey.until(
      "remote native preedit cancellation",
      () =>
        journey.desktop.renderer.host.renderer.editingTarget()?.composing === false &&
        journey.read("read-html") === "<p></p>",
      10_000,
    );
    await Bun.write(`${coordinateFile}.cancel`, "1");
    console.log("CONTROLLED host Page preedit cancelled");
    if (guestInput) {
      const { openApp } = await import("../../sdk/system/apps.ts");
      await openApp("dosbox");
      await journey.until(
        "native DOSBox worker canvas",
        () =>
          !!journey.find(
            (content) =>
              (content.canvasSurface as { profile?: string } | undefined)?.profile === "worker",
          )?.rect,
        20_000,
      );
      // The guest's DOS prompt appears after the worker has mounted its
      // canvas. The standalone native DOSBox persistence journey uses the
      // same boot interval before sending its first command.
      await Bun.sleep(8_000);
      const canvas = journey.find(
        (content) =>
          (content.canvasSurface as { profile?: string } | undefined)?.profile === "worker",
      )?.rect;
      if (!canvas || canvas.width < 100 || canvas.height < 100)
        throw new Error("Native DOSBox did not expose a usable guest canvas");
      console.log("GUEST host canvas", JSON.stringify(canvas));
      await Bun.write(
        `${coordinateFile}.guest-canvas`,
        JSON.stringify({ x: canvas.left + canvas.width / 2, y: canvas.top + canvas.height / 2 }),
      );
      await journey.until(
        "remote DOSBox command",
        async () =>
          (await readFile(`${coordinateFile}.guest-command-sent`, "utf8").catch(() => "")) === "1",
        30_000,
      );
      const path = "/Home/Library/dosbox/A.TXT";
      let bytes: number[] = [];
      await journey.until(
        "remote DOSBox guest file contents",
        async () => {
          if (!(await journey.files.stat(path))) return false;
          bytes = [...new Uint8Array(await (await journey.files.readBlob(path)).arrayBuffer())];
          return bytes.length >= 4;
        },
        30_000,
      );
      if (bytes.join(",") !== "104,105,13,10")
        throw new Error(`Remote DOSBox guest wrote unexpected bytes: ${bytes.join(",")}`);
      await Bun.write(`${coordinateFile}.guest-done`, "1");
      console.log("CONTROLLED host DOSBox received remote pointer and physical keys");
    }
    if (protectedControls) {
      const { openApp } = await import("../../sdk/system/apps.ts");
      await openApp("settings-yorenet");
      await journey.until(
        "native Remote Desktop Settings tab",
        () => !!journey.find((content) => content.text === "Remote Desktop")?.rect,
      );
      const tab = requiredFixtureValue(
        requiredFixtureValue(
          journey.find((content) => content.text === "Remote Desktop"),
          'Expected fixture value: journey.find((content) => content.text === "Remote Desktop")',
        ).rect,
        'Expected fixture value: journey.find((content) => content.text === "Remote Desktop")!.rect',
      );
      await Bun.write(
        `${coordinateFile}.settings-tab`,
        JSON.stringify({ x: tab.left + tab.width / 2, y: tab.top + tab.height / 2 }),
      );
      await journey.until(
        "remote Settings tab selection",
        () => !!journey.find((content) => content.text === "Enabled")?.rect,
      );
      const enabledControl = requiredFixtureValue(
        requiredFixtureValue(
          journey.find((content) => content.text === "Enabled"),
          'Expected fixture value: journey.find((content) => content.text === "Enabled")',
        ).rect,
        'Expected fixture value: journey.find((content) => content.text === "Enabled")!.rect',
      );
      await Bun.write(
        `${coordinateFile}.settings-enabled`,
        JSON.stringify({
          x: enabledControl.left + enabledControl.width / 2,
          y: enabledControl.top + enabledControl.height / 2,
        }),
      );
      await journey.until(
        "remote persistent sharing attempt",
        async () =>
          (await readFile(`${coordinateFile}.settings-enabled-sent`, "utf8").catch(() => "")) ===
          "1",
      );
      await Bun.sleep(100);
      if (!remoteDesktopEnabled.get())
        throw new Error("Native remote click changed the persistent sharing permission");
      const stop = journey.find((content) => content.text === "Stop current session")?.rect;
      if (!stop) throw new Error("Native Settings did not expose Stop current session");
      await Bun.write(
        `${coordinateFile}.settings-stop`,
        JSON.stringify({ x: stop.left + stop.width / 2, y: stop.top + stop.height / 2 }),
      );
      await journey.until(
        "remote Stop current session attempt",
        async () =>
          (await readFile(`${coordinateFile}.settings-stop-sent`, "utf8").catch(() => "")) === "1",
      );
      await Bun.sleep(100);
      const { activeRemoteDesktopSession } = await import("../../sdk/net/remote-desktop-host.ts");
      if (!activeRemoteDesktopSession()?.control)
        throw new Error("Native remote click stopped or revoked the host session");
      await Bun.write(`${coordinateFile}.protected-done`, "1");
      await journey.until(
        "native client observes protected controls",
        async () =>
          (await readFile(`${coordinateFile}.protected-observed`, "utf8").catch(() => "")) === "1",
      );
      console.log("PROTECTED host sharing and Stop controls refused remote input");
    }
    for (const type of [0x400, 0x401, 0x402] as const) journey.mouse(type, 5, 5);
    await Bun.write(`${coordinateFile}.revoked`, "1");
    await journey.until(
      "native viewer observes local takeover",
      async () =>
        (await readFile(`${coordinateFile}.revocation-observed`, "utf8").catch(() => "")) === "1",
      10_000,
    );
    console.log("TAKEOVER host control revoked");
    if (soakMs) {
      const { join } = await import("../../sdk/net/rooms.ts");
      const side = await join("native-soak", {
        app: "remote-desktop-soak",
        password: coordinateFile,
      });
      let sidePings = 0;
      side.channel("ping").onMessage(({ from, data }) => {
        sidePings++;
        side.channel("pong").send(data, from);
      });
      const startedAt = performance.now();
      let nextSampleAt = 0;
      let edits = 0;
      const samples: ReturnType<typeof soakSample>[] = [];
      try {
        for (const type of [0x400, 0x401, 0x402] as const) journey.mouse(type, caret.x, caret.y);
        journey.focusWindow();
        while (performance.now() - startedAt < soakMs) {
          const elapsedMs = Math.round(performance.now() - startedAt);
          if (elapsedMs >= nextSampleAt) {
            const sample = soakSample(elapsedMs, {
              edits,
              sidePings,
              nativeResources: journey.desktop.renderer.native.resources,
              nativeResourceKinds: journey.desktop.renderer.native.resourceKinds,
              gpuInFlight: journey.desktop.renderer.window.poll().inFlight,
            });
            samples.push(sample);
            await Bun.write(`${coordinateFile}.host-soak.json`, JSON.stringify(samples));
            console.log("SOAK host", JSON.stringify(sample));
            if (sample.rssMb > soakMaxRssMb)
              throw new Error(`Native host soak exceeded ${String(soakMaxRssMb)} MB RSS`);
            nextSampleAt += soakSampleMs;
          }
          // Real SDL text ingress and undo animate the shared Page owner
          // while keeping document size and history bounded.
          const letter = edits++ % 2 ? "B" : "A";
          journey.text(TEXT_INPUT, letter);
          await journey.until(
            "native soak edit",
            () => journey.read("read-html") === `<p>${letter}</p>`,
          );
          journey.key("z", GUI);
          await journey.until("native soak undo", () => journey.read("read-html") === "<p></p>");
          await Bun.sleep(500);
        }
        samples.push(
          soakSample(Math.round(performance.now() - startedAt), {
            edits,
            sidePings,
            nativeResources: journey.desktop.renderer.native.resources,
            nativeResourceKinds: journey.desktop.renderer.native.resourceKinds,
            gpuInFlight: journey.desktop.renderer.window.poll().inFlight,
          }),
        );
        await Bun.write(`${coordinateFile}.host-soak.json`, JSON.stringify(samples));
        await Bun.write(`${coordinateFile}.host-soak-done`, "1");
        await journey.until(
          "native client soak completion",
          async () =>
            (await readFile(`${coordinateFile}.client-soak-done`, "utf8").catch(() => "")) === "1",
          60_000,
        );
      } finally {
        side.leave();
      }
    }
    if (phaseFile) {
      await journey.until(
        "signaling relay resumes",
        async () => (await readFile(`${phaseFile}.resumed`, "utf8").catch(() => "")) === "1",
        30_000,
      );
      await journey.until(
        "second native viewing consent",
        () => !!journey.find((content) => content.text === "Allow viewing")?.rect,
        30_000,
      );
      const again = requiredFixtureValue(
        requiredFixtureValue(
          journey.find((content) => content.text === "Allow viewing"),
          'Expected fixture value: journey.find((content) => content.text === "Allow viewing")',
        ).rect,
        'Expected fixture value: journey.find((content) => content.text === "Allow viewing")!.rect',
      );
      const againX = again.left + again.width / 2;
      const againY = again.top + again.height / 2;
      for (const type of [0x400, 0x401, 0x402] as const) journey.mouse(type, againX, againY);
      await journey.until(
        "new session frame after signaling recovery",
        async () => (await readFile(`${phaseFile}.reconnected`, "utf8").catch(() => "")) === "1",
        30_000,
      );
      console.log("RECOVERED host approved new viewing session");
    }
  } else {
    directory = await (
      await import("../../sdk/net/remote-desktop.ts")
    ).RemoteDesktopDirectory.open();
    console.log("READY client");
    const deadline = performance.now() + 30_000;
    let host = directory.hosts.find((entry) => entry.name === "Page Test");
    while (!host && performance.now() < deadline) {
      await Bun.sleep(100);
      host = directory.hosts.find((entry) => entry.name === "Page Test");
    }
    if (!host) throw new Error("Native client did not discover native host");
    let resolveFrame!: (frame: {
      pixels: { width: number; height: number; data: Uint8ClampedArray };
    }) => void;
    const frame = new Promise<{
      pixels: { width: number; height: number; data: Uint8ClampedArray };
    }>((resolve) => {
      resolveFrame = resolve;
    });
    let closedReason: string | null = null;
    let receivedFrames = 0;
    let latestFrame: {
      pixels: { width: number; height: number; data: Uint8ClampedArray };
    } | null = null;
    let firstFrameAt: bigint | null = null;
    const readClosedReason = (): string | null => closedReason;
    const readLatestFrame = (): typeof latestFrame => latestFrame;
    const readFirstFrameAt = (): bigint | null => firstFrameAt;
    const connection = await directory.connect(
      host,
      (value) => {
        receivedFrames++;
        latestFrame = value;
        firstFrameAt ??= process.hrtime.bigint();
        resolveFrame(value);
      },
      (reason) => {
        closedReason = reason;
      },
    );
    const hasControl = (): boolean => connection.control;
    try {
      const received = await Promise.race([
        frame,
        Bun.sleep(30_000).then(() => {
          throw new Error("Native client did not receive native host pixels");
        }),
      ]);
      if (
        received.pixels.width < 1 ||
        received.pixels.height < 1 ||
        received.pixels.data.length !== received.pixels.width * received.pixels.height * 4 ||
        !received.pixels.data.some((byte) => byte !== 0)
      )
        throw new Error("Native client received an invalid frame");
      if (process.env.YORE_RD_LATENCY_PROBE === "1") {
        const approvedAt = BigInt(await readFile(`${coordinateFile}.approved-ns`, "utf8"));
        const delayMs =
          Number(
            requiredFixtureValue(readFirstFrameAt(), "First native frame timestamp missing") -
              approvedAt,
          ) / 1_000_000;
        if (delayMs < 0) throw new Error("Native first frame preceded local viewing approval");
        console.log(`LATENCY approval-to-first-frame ${delayMs.toFixed(1)} ms`);
      }
      console.log(`FRAME ${String(received.pixels.width)}x${String(received.pixels.height)}`);
      if (phaseFile) {
        await Bun.write(`${phaseFile}.frame`, "1");
        const outageDeadline = performance.now() + 30_000;
        let paused = false;
        while (!paused && performance.now() < outageDeadline) {
          paused = (await readFile(`${phaseFile}.paused`, "utf8").catch(() => "")) === "1";
          if (!paused) await Bun.sleep(50);
        }
        if (!paused) throw new Error("Signaling outage did not start");
        if (readClosedReason())
          throw new Error(`Viewing closed during signaling outage: ${String(readClosedReason())}`);
      }
      if (!connection.requestControl()) throw new Error("Native client could not request control");
      const controlDeadline = performance.now() + 30_000;
      while (!hasControl() && performance.now() < controlDeadline) await Bun.sleep(50);
      if (!hasControl()) throw new Error("Native client did not receive control grant");
      let home: { x: number; y: number } | null = null;
      while (!home && performance.now() < controlDeadline) {
        try {
          home = JSON.parse(await readFile(coordinateFile, "utf8")) as { x: number; y: number };
        } catch {
          await Bun.sleep(50);
        }
      }
      if (!home || !Number.isFinite(home.x) || !Number.isFinite(home.y))
        throw new Error("Native host did not share a valid Home coordinate");
      const readyDeadline = performance.now() + 10_000;
      let readyForClick = false;
      while (!readyForClick && performance.now() < readyDeadline) {
        readyForClick =
          (await readFile(`${coordinateFile}.control-ready`, "utf8").catch(() => "")) === "1";
        if (!readyForClick) await Bun.sleep(50);
      }
      if (!readyForClick) throw new Error("Native host did not arm its Home launch check");
      let launched = false;
      for (let attempt = 0; attempt < 4 && !launched; attempt++) {
        if (!hasControl()) throw new Error("Native control grant was lost before Home launch");
        for (let click = 0; click < 2; click++) {
          connection.pointer({ type: "down", x: home.x, y: home.y, button: 0, buttons: 1 });
          connection.pointer({ type: "up", x: home.x, y: home.y, button: 0, buttons: 0 });
          if (click === 0) await Bun.sleep(120);
        }
        console.log(`CONTROL client Home double-click attempt ${String(attempt + 1)}`);
        const attemptDeadline = performance.now() + 3_000;
        while (!launched && performance.now() < attemptDeadline) {
          launched = (await readFile(`${coordinateFile}.opened`, "utf8").catch(() => "")) === "1";
          if (!launched) await Bun.sleep(50);
        }
      }
      if (!launched) throw new Error("Native host did not launch Home from remote control");
      let editor: { x: number; y: number } | null = null;
      const editorDeadline = performance.now() + 30_000;
      while (!editor && performance.now() < editorDeadline) {
        try {
          editor = JSON.parse(await readFile(`${coordinateFile}.editor`, "utf8")) as {
            x: number;
            y: number;
          };
        } catch {
          await Bun.sleep(50);
        }
      }
      if (!editor || !Number.isFinite(editor.x) || !Number.isFinite(editor.y))
        throw new Error("Native host did not share a valid editor coordinate");
      if (!hasControl()) throw new Error("Native control grant was lost before text input");
      connection.pointer({ type: "down", x: editor.x, y: editor.y, button: 0, buttons: 1 });
      connection.pointer({ type: "up", x: editor.x, y: editor.y, button: 0, buttons: 0 });
      connection.text("native 日本");
      const textDeadline = performance.now() + 30_000;
      let inserted = false;
      while (!inserted && performance.now() < textDeadline) {
        inserted = (await readFile(`${coordinateFile}.text`, "utf8").catch(() => "")) === "1";
        if (!inserted) await Bun.sleep(50);
      }
      if (!inserted) throw new Error("Native host did not insert remote Unicode text");
      for (const kind of ["down", "up"] as const)
        connection.key({
          kind,
          key: "ArrowLeft",
          code: "ArrowLeft",
          keyCode: 37,
          location: 0,
          repeat: false,
          composing: false,
          modifiers: { ctrl: false, alt: true, shift: true, meta: false },
        });
      const selectionDeadline = performance.now() + 30_000;
      let selected = false;
      while (!selected && performance.now() < selectionDeadline) {
        selected = (await readFile(`${coordinateFile}.selection`, "utf8").catch(() => "")) === "1";
        if (!selected) await Bun.sleep(50);
      }
      if (!selected) throw new Error("Native host did not select remote Japanese text");
      const heldMeta = { ctrl: false, alt: false, shift: false, meta: true };
      const releasedMeta = { ...heldMeta, meta: false };
      connection.key({
        kind: "down",
        key: "Meta",
        code: "MetaLeft",
        keyCode: 91,
        location: 1,
        repeat: false,
        composing: false,
        modifiers: heldMeta,
      });
      for (const kind of ["down", "up"] as const)
        connection.key({
          kind,
          key: "z",
          code: "KeyZ",
          keyCode: 90,
          location: 0,
          repeat: false,
          composing: false,
          modifiers: heldMeta,
        });
      connection.key({
        kind: "up",
        key: "Meta",
        code: "MetaLeft",
        keyCode: 91,
        location: 1,
        repeat: false,
        composing: false,
        modifiers: releasedMeta,
      });
      const undoDeadline = performance.now() + 30_000;
      let undone = false;
      while (!undone && performance.now() < undoDeadline) {
        undone = (await readFile(`${coordinateFile}.undo`, "utf8").catch(() => "")) === "1";
        if (!undone) await Bun.sleep(50);
      }
      if (!undone) throw new Error("Native host did not undo remote text");
      connection.preedit("にほ", 0, 2);
      const preeditDeadline = performance.now() + 10_000;
      let composing = false;
      while (!composing && performance.now() < preeditDeadline) {
        composing = (await readFile(`${coordinateFile}.preedit`, "utf8").catch(() => "")) === "1";
        if (!composing) await Bun.sleep(50);
      }
      if (!composing) throw new Error("Native host did not display remote preedit");
      connection.cancelComposition();
      const cancellationDeadline = performance.now() + 10_000;
      let cancelled = false;
      while (!cancelled && performance.now() < cancellationDeadline) {
        cancelled = (await readFile(`${coordinateFile}.cancel`, "utf8").catch(() => "")) === "1";
        if (!cancelled) await Bun.sleep(50);
      }
      if (!cancelled) throw new Error("Native host did not cancel remote preedit");
      if (guestInput) {
        const deadline = performance.now() + 30_000;
        let canvas: { x: number; y: number } | null = null;
        while (!canvas && performance.now() < deadline) {
          try {
            canvas = JSON.parse(await readFile(`${coordinateFile}.guest-canvas`, "utf8")) as {
              x: number;
              y: number;
            };
          } catch {
            await Bun.sleep(50);
          }
        }
        if (!canvas || !Number.isFinite(canvas.x) || !Number.isFinite(canvas.y))
          throw new Error("Native host did not expose a valid DOSBox canvas coordinate");
        connection.pointer({ type: "down", x: canvas.x, y: canvas.y, button: 0, buttons: 1 });
        connection.pointer({ type: "up", x: canvas.x, y: canvas.y, button: 0, buttons: 0 });
        for (const character of "echo hi > a.txt\n") {
          if (character === ">")
            connection.key({
              kind: "down",
              key: "Shift",
              code: "ShiftLeft",
              keyCode: 16,
              location: 1,
              repeat: false,
              composing: false,
              modifiers: { ctrl: false, alt: false, shift: true, meta: false },
            });
          const letter = /^[a-z]$/.test(character);
          const key = character === "\n" ? "Enter" : character;
          const code = letter
            ? `Key${character.toUpperCase()}`
            : character === " "
              ? "Space"
              : character === ">" || character === "."
                ? "Period"
                : "Enter";
          const keyCode = letter
            ? character.toUpperCase().charCodeAt(0)
            : character === " "
              ? 32
              : character === "\n"
                ? 13
                : 190;
          for (const kind of ["down", "up"] as const)
            connection.key({
              kind,
              key,
              code,
              keyCode,
              location: 0,
              repeat: false,
              composing: false,
              modifiers: { ctrl: false, alt: false, shift: character === ">", meta: false },
            });
          if (character === ">")
            connection.key({
              kind: "up",
              key: "Shift",
              code: "ShiftLeft",
              keyCode: 16,
              location: 1,
              repeat: false,
              composing: false,
              modifiers: { ctrl: false, alt: false, shift: false, meta: false },
            });
          await Bun.sleep(45);
        }
        if (process.env.YORE_RD_GUEST_SHOT && readLatestFrame()) {
          await Bun.sleep(1500);
          const shotFrame = requiredFixtureValue(
            readLatestFrame(),
            "Native guest screenshot has no frame",
          );
          const { compressedPngBytesFromRgba } = await import("../../sdk/platform/pixels-png.ts");
          await Bun.write(
            process.env.YORE_RD_GUEST_SHOT,
            await compressedPngBytesFromRgba(
              shotFrame.pixels.width,
              shotFrame.pixels.height,
              shotFrame.pixels.data,
            ),
          );
          console.log("GUEST client received frames", receivedFrames);
        }
        await Bun.write(`${coordinateFile}.guest-command-sent`, "1");
        const resultDeadline = performance.now() + 30_000;
        while ((await readFile(`${coordinateFile}.guest-done`, "utf8").catch(() => "")) !== "1") {
          if (performance.now() > resultDeadline)
            throw new Error("Native host did not verify remote DOSBox guest input");
          await Bun.sleep(50);
        }
        console.log("CONTROLLED client wrote DOSBox file through remote pointer and keys");
      }
      if (protectedControls) {
        const point = async (suffix: string) => {
          const deadline = performance.now() + 10_000;
          while (performance.now() < deadline) {
            try {
              const value = JSON.parse(await readFile(`${coordinateFile}.${suffix}`, "utf8")) as {
                x: number;
                y: number;
              };
              if (Number.isFinite(value.x) && Number.isFinite(value.y)) return value;
            } catch {
              await Bun.sleep(50);
            }
          }
          throw new Error(`Native host did not expose ${suffix} coordinate`);
        };
        const click = ({ x, y }: { x: number; y: number }) => {
          connection.pointer({ type: "down", x, y, button: 0, buttons: 1 });
          connection.pointer({ type: "up", x, y, button: 0, buttons: 0 });
        };
        click(await point("settings-tab"));
        click(await point("settings-enabled"));
        await Bun.write(`${coordinateFile}.settings-enabled-sent`, "1");
        click(await point("settings-stop"));
        await Bun.write(`${coordinateFile}.settings-stop-sent`, "1");
        const deadline = performance.now() + 10_000;
        while (
          (await readFile(`${coordinateFile}.protected-done`, "utf8").catch(() => "")) !== "1"
        ) {
          if (performance.now() > deadline)
            throw new Error("Native host did not verify protected controls");
          await Bun.sleep(50);
        }
        if (!hasControl())
          throw new Error("Native protected control attempt unexpectedly revoked viewing control");
        await Bun.write(`${coordinateFile}.protected-observed`, "1");
        console.log("PROTECTED client could not change host sharing controls");
      }
      const takeoverDeadline = performance.now() + 10_000;
      let takeoverSent = false;
      while (!takeoverSent && performance.now() < takeoverDeadline) {
        takeoverSent =
          (await readFile(`${coordinateFile}.revoked`, "utf8").catch(() => "")) === "1";
        if (!takeoverSent) await Bun.sleep(50);
      }
      if (!takeoverSent) throw new Error("Native host did not perform local takeover");
      while (hasControl() && performance.now() < takeoverDeadline) await Bun.sleep(50);
      if (hasControl()) throw new Error("Native viewer kept control after local takeover");
      if (readClosedReason())
        throw new Error(
          `Native viewing ended during local takeover: ${String(readClosedReason())}`,
        );
      await Bun.write(`${coordinateFile}.revocation-observed`, "1");
      if (phaseFile) await Bun.write(`${phaseFile}.action`, "1");
      if (soakMs) {
        const { join } = await import("../../sdk/net/rooms.ts");
        const side = await join("native-soak", {
          app: "remote-desktop-soak",
          password: coordinateFile,
        });
        let sideSent = 0;
        let sidePongs = 0;
        side.channel("pong").onMessage(() => sidePongs++);
        const ping = setInterval(() => {
          side.channel("ping").send(++sideSent);
        }, 1000);
        const startedAt = performance.now();
        let nextSampleAt = 0;
        const samples: ReturnType<typeof soakSample>[] = [];
        try {
          while (performance.now() - startedAt < soakMs) {
            if (readClosedReason())
              throw new Error(`Native soak viewing closed: ${String(readClosedReason())}`);
            const elapsedMs = Math.round(performance.now() - startedAt);
            if (elapsedMs >= nextSampleAt) {
              const sample = soakSample(elapsedMs, {
                receivedFrames,
                sideSent,
                sidePongs,
                nativeResources: journey.desktop.renderer.native.resources,
                nativeResourceKinds: journey.desktop.renderer.native.resourceKinds,
                gpuInFlight: journey.desktop.renderer.window.poll().inFlight,
              });
              samples.push(sample);
              await Bun.write(`${coordinateFile}.client-soak.json`, JSON.stringify(samples));
              console.log("SOAK client", JSON.stringify(sample));
              if (sample.rssMb > soakMaxRssMb)
                throw new Error(`Native client soak exceeded ${String(soakMaxRssMb)} MB RSS`);
              nextSampleAt += soakSampleMs;
            }
            await Bun.sleep(1000);
          }
          samples.push(
            soakSample(Math.round(performance.now() - startedAt), {
              receivedFrames,
              sideSent,
              sidePongs,
              nativeResources: journey.desktop.renderer.native.resources,
              nativeResourceKinds: journey.desktop.renderer.native.resourceKinds,
              gpuInFlight: journey.desktop.renderer.window.poll().inFlight,
            }),
          );
          await Bun.write(`${coordinateFile}.client-soak.json`, JSON.stringify(samples));
          if (readClosedReason())
            throw new Error(`Native soak viewing closed: ${String(readClosedReason())}`);
          if (receivedFrames <= Math.max(2, Math.floor(soakMs / 10_000)))
            throw new Error(`Native soak received only ${String(receivedFrames)} frames`);
          if (sidePongs < Math.floor(soakMs / 2000))
            throw new Error(
              `Native soak received only ${String(sidePongs)}/${String(sideSent)} side-room pongs`,
            );
          await Bun.write(`${coordinateFile}.client-soak-done`, "1");
        } finally {
          clearInterval(ping);
          side.leave();
        }
      }
    } finally {
      connection.close();
    }
    if (phaseFile) {
      const resumedDeadline = performance.now() + 30_000;
      let resumed = false;
      while (!resumed && performance.now() < resumedDeadline) {
        resumed = (await readFile(`${phaseFile}.resumed`, "utf8").catch(() => "")) === "1";
        if (!resumed) await Bun.sleep(50);
      }
      if (!resumed) throw new Error("Signaling relay did not resume");
      // The host's per-peer request limit is five seconds after the first
      // admission, independent of the signaling outage.
      await Bun.sleep(5_100);
      const currentHost = directory.hosts.find((entry) => entry.name === "Page Test");
      if (!currentHost) throw new Error("Recovered signaling did not list native host");
      let acceptFrame!: () => void;
      const nextFrame = new Promise<void>((resolve) => {
        acceptFrame = resolve;
      });
      const second = await directory.connect(
        currentHost,
        () => {
          acceptFrame();
        },
        () => {},
      );
      try {
        await Promise.race([
          nextFrame,
          Bun.sleep(30_000).then(() => {
            throw new Error("No frame after signaling recovery");
          }),
        ]);
        await Bun.write(`${phaseFile}.reconnected`, "1");
        console.log("RECOVERED client received a new approved frame");
      } finally {
        second.close();
      }
    }
  }
} finally {
  console.log(`CLEANUP ${role} begin`);
  directory?.close();
  console.log(`CLEANUP ${role} directory`);
  await journey.dispose();
  console.log(`CLEANUP ${role} desktop`);
  if (role === "host" && nativeTrace) {
    const summary = traceSummary();
    await Bun.write(`${coordinateFile}.host-trace.json`, JSON.stringify(summary));
    console.log("NATIVE TRACE host", JSON.stringify(summary));
  }
  await rm(profile, { recursive: true, force: true });
  console.log(`CLEANUP ${role} profile`);
}
// The network stack retains relay WebSockets for reuse in a full desktop
// process. This disposable acceptance child has completed its teardown.
process.exit(0);
