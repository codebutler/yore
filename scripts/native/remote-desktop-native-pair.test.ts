import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const gpu =
  process.env.YORE_SKIA_GPU_TESTS === "1" &&
  process.env.YORE_SKIA_FFI_LIBRARY &&
  process.env.YORE_RTC_LIBRARY &&
  process.env.YORE_NET_TEST_RELAY
    ? test
    : test.skip;
const gpuWithRtc =
  process.env.YORE_SKIA_GPU_TESTS === "1" &&
  process.env.YORE_SKIA_FFI_LIBRARY &&
  process.env.YORE_RTC_LIBRARY
    ? test
    : test.skip;
const soakMs = Number(process.env.YORE_RD_SOAK_MS ?? 0);
const nativeVisibility =
  process.platform === "darwin" &&
  process.env.YORE_RD_NATIVE_VISIBILITY_TESTS === "1" &&
  process.env.YORE_SKIA_GPU_TESTS === "1" &&
  process.env.YORE_SKIA_FFI_LIBRARY &&
  process.env.YORE_RTC_LIBRARY &&
  process.env.YORE_NET_TEST_RELAY
    ? test
    : test.skip;

nativeVisibility(
  "minimizing a native Skia host ends control and requires fresh viewing approval",
  async () => {
    const child = new URL("./remote-desktop-visibility-child.ts", import.meta.url).pathname;
    const shared = await mkdtemp(join(tmpdir(), "yore-rd-native-visibility-"));
    const coordinateFile = join(shared, "session");
    const launch = (role: "host" | "client") =>
      Bun.spawn(["bun", child, role], {
        cwd: new URL("../../", import.meta.url).pathname,
        env: { ...process.env, YORE_RD_VISIBILITY_COORD_FILE: coordinateFile },
        stdout: "inherit",
        stderr: "inherit",
      });
    const waitMarker = async (suffix: string) => {
      const deadline = performance.now() + 40_000;
      while (performance.now() < deadline) {
        if ((await readFile(`${coordinateFile}.${suffix}`, "utf8").catch(() => "")) === "1") return;
        await Bun.sleep(50);
      }
      throw new Error(`Native visibility step timed out: ${suffix}`);
    };
    const setMinimized = async (pid: number, minimized: boolean) => {
      const script = `tell application "System Events" to tell (first process whose unix id is ${String(pid)}) to set value of attribute "AXMinimized" of first window to ${String(minimized)}`;
      const action = Bun.spawn(["osascript", "-e", script], { stdout: "pipe", stderr: "pipe" });
      const [status, stderr] = await Promise.all([
        action.exited,
        new Response(action.stderr).text(),
      ]);
      if (status !== 0) throw new Error(`macOS window minimization failed: ${stderr}`);
    };
    const host = launch("host");
    const client = launch("client");
    let minimized = false;
    try {
      await Promise.all([waitMarker("host-control"), waitMarker("client-control")]);
      await setMinimized(host.pid, true);
      minimized = true;
      await Promise.all([waitMarker("host-hidden"), waitMarker("client-closed")]);
      await setMinimized(host.pid, false);
      minimized = false;
      await Bun.write(`${coordinateFile}.resume`, "1");
      expect(await client.exited).toBe(0);
      expect(await host.exited).toBe(0);
    } finally {
      if (minimized && host.exitCode === null) await setMinimized(host.pid, false).catch(() => {});
      if (client.exitCode === null) client.kill();
      if (host.exitCode === null) host.kill();
      await rm(shared, { recursive: true, force: true });
    }
  },
  180_000,
);

gpu(
  "two native Skia peers launch Home, edit and compose Page text, then revoke control",
  async () => {
    const child = new URL("./remote-desktop-peer-child.ts", import.meta.url).pathname;
    const shared = await mkdtemp(join(tmpdir(), "yore-rd-native-pair-"));
    const launch = (role: "host" | "client") =>
      Bun.spawn(["bun", child, role], {
        cwd: new URL("../../", import.meta.url).pathname,
        env: { ...process.env, YORE_RD_PAIR_COORD_FILE: join(shared, "host-home.json") },
        stdout: "inherit",
        stderr: "inherit",
      });
    const host = launch("host");
    try {
      // The local relay replays signed host advertisements, so the client can
      // start immediately. Distinct child processes also give each desktop
      // independent identity, SDL state, and native RTC globals.
      const client = launch("client");
      try {
        expect(await client.exited).toBe(0);
      } finally {
        if (client.exitCode === null) client.kill();
      }
      expect(await host.exited).toBe(0);
      if (process.env.YORE_RD_NATIVE_TRACE === "1") {
        const trace = JSON.parse(
          await readFile(join(shared, "host-home.json.host-trace.json"), "utf8"),
        ) as { capture: Record<string, { count: number }> };
        expect(trace.capture["remote-capture-draw"]?.count).toBeGreaterThan(0);
        expect(trace.capture["remote-capture-readback"]?.count).toBeGreaterThan(0);
        expect(trace.capture["remote-capture-copy"]?.count).toBeGreaterThan(0);
      }
      if (soakMs) {
        const hostSamples = JSON.parse(
          await readFile(join(shared, "host-home.json.host-soak.json"), "utf8"),
        ) as Array<{ elapsedMs: number; rssMb: number; edits: number; sidePings: number }>;
        const clientSamples = JSON.parse(
          await readFile(join(shared, "host-home.json.client-soak.json"), "utf8"),
        ) as Array<{
          elapsedMs: number;
          rssMb: number;
          receivedFrames: number;
          sideSent: number;
          sidePongs: number;
        }>;
        expect(hostSamples.length).toBeGreaterThanOrEqual(2);
        expect(clientSamples.length).toBeGreaterThanOrEqual(2);
        expect(
          required(hostSamples.at(-1), "scripts/native/remote-desktop-native-pair.test.ts:130")
            .elapsedMs,
        ).toBeGreaterThanOrEqual(soakMs);
        expect(
          required(clientSamples.at(-1), "scripts/native/remote-desktop-native-pair.test.ts:131")
            .elapsedMs,
        ).toBeGreaterThanOrEqual(soakMs);
        expect(
          required(hostSamples.at(-1), "scripts/native/remote-desktop-native-pair.test.ts:132")
            .edits,
        ).toBeGreaterThan(Math.floor(soakMs / 1000));
        expect(
          required(clientSamples.at(-1), "scripts/native/remote-desktop-native-pair.test.ts:133")
            .receivedFrames,
        ).toBeGreaterThan(Math.max(2, Math.floor(soakMs / 10_000)));
        expect(
          required(clientSamples.at(-1), "scripts/native/remote-desktop-native-pair.test.ts:136")
            .sidePongs,
        ).toBeGreaterThan(Math.floor(soakMs / 2000));
        console.log("NATIVE SOAK host", JSON.stringify(hostSamples));
        console.log("NATIVE SOAK client", JSON.stringify(clientSamples));
      }
    } finally {
      if (host.exitCode === null) host.kill();
      await rm(shared, { recursive: true, force: true });
    }
  },
  240_000 + soakMs,
);

gpuWithRtc(
  "native peers keep control during signaling outage and reconnect after relay recovery",
  async () => {
    const root = new URL("../../", import.meta.url).pathname;
    const child = new URL("./remote-desktop-peer-child.ts", import.meta.url).pathname;
    const relayScript = new URL("../e2e/local-nostr-relay.ts", import.meta.url).pathname;
    const reserved = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
    const port = new URL(reserved.url).port;
    await reserved.stop(true);
    const relayUrl = `http://127.0.0.1:${port}`;
    const relay = Bun.spawn(["bun", relayScript, port], {
      cwd: root,
      stdout: "inherit",
      stderr: "inherit",
    });
    const shared = await mkdtemp(join(tmpdir(), "yore-rd-relay-flap-"));
    const phaseFile = join(shared, "signaling");
    const launch = (role: "host" | "client") =>
      Bun.spawn(["bun", child, role], {
        cwd: root,
        env: {
          ...process.env,
          YORE_NET_TEST_RELAY: `ws://127.0.0.1:${port}/`,
          YORE_RD_PAIR_COORD_FILE: join(shared, "host-home.json"),
          YORE_RD_NETWORK_PHASE_FILE: phaseFile,
        },
        stdout: "inherit",
        stderr: "inherit",
      });
    try {
      const deadline = performance.now() + 10_000;
      let ready = false;
      while (!ready && performance.now() < deadline) {
        ready = await fetch(`${relayUrl}/_test/status`)
          .then((response) => response.ok)
          .catch(() => false);
        if (!ready) await Bun.sleep(50);
      }
      if (!ready) throw new Error("Local signaling relay did not start");
      const host = launch("host");
      try {
        const client = launch("client");
        try {
          const frameDeadline = performance.now() + 30_000;
          let framed = false;
          while (!framed && performance.now() < frameDeadline) {
            framed = (await readFile(`${phaseFile}.frame`, "utf8").catch(() => "")) === "1";
            if (!framed) await Bun.sleep(50);
          }
          if (!framed) throw new Error("Native peers did not exchange a frame before relay outage");
          const pause = await fetch(`${relayUrl}/_test/pause`, { method: "POST" });
          if (!pause.ok) throw new Error("Local signaling relay refused pause");
          const droppedDeadline = performance.now() + 10_000;
          let dropped = false;
          while (!dropped && performance.now() < droppedDeadline) {
            const status = (await fetch(`${relayUrl}/_test/status`).then((response) =>
              response.json(),
            )) as { paused: boolean; clients: number };
            dropped = status.paused && status.clients === 0;
            if (!dropped) await Bun.sleep(50);
          }
          if (!dropped) throw new Error("Signaling sockets did not close during outage");
          await Bun.write(`${phaseFile}.paused`, "1");
          const actionDeadline = performance.now() + 60_000;
          let acted = false;
          while (!acted && performance.now() < actionDeadline) {
            acted = (await readFile(`${phaseFile}.action`, "utf8").catch(() => "")) === "1";
            if (!acted) await Bun.sleep(50);
          }
          if (!acted) throw new Error("Native peers did not finish control during relay outage");
          const resume = await fetch(`${relayUrl}/_test/resume`, { method: "POST" });
          if (!resume.ok) throw new Error("Local signaling relay refused resume");
          await Bun.write(`${phaseFile}.resumed`, "1");
          expect(await client.exited).toBe(0);
          expect(await host.exited).toBe(0);
        } finally {
          if (client.exitCode === null) client.kill();
        }
      } finally {
        if (host.exitCode === null) host.kill();
      }
    } finally {
      await fetch(`${relayUrl}/_test/resume`, { method: "POST" }).catch(() => {});
      if (relay.exitCode === null) relay.kill();
      await rm(shared, { recursive: true, force: true });
    }
  },
  180_000,
);
