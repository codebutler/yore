import { expect, mock, test } from "bun:test";

// The DOOM adapter's load policy, headless: the SDL engine and its canvas
// host are stand-ins that record what the adapter asks of them. bun's
// mock.module is process-wide, so each stand-in keeps the real module's other
// exports for any test file loaded after this one.
const realEngine = await import("./doom-engine.ts");
const realHost = await import("../renderer/dom/engine-host.ts");
const boots: { extraArgs?: string[]; useUserWads?: boolean }[] = [];
let finishBoot: (() => void) | null = null;
let failBoot: ((error: Error) => void) | null = null;
let shutdowns = 0;

mock.module("./doom-engine.ts", () => ({
  ...realEngine,
  bootEngine: (options: { extraArgs?: string[]; useUserWads?: boolean }) => {
    boots.push({ extraArgs: options.extraArgs, useUserWads: options.useUserWads });
    return new Promise<void>((resolve, reject) => {
      finishBoot = resolve;
      failBoot = reject;
    });
  },
  shutdownEngine: async () => {
    shutdowns += 1;
  },
}));
mock.module("../renderer/dom/engine-host.ts", () => ({
  ...realHost,
  createEngineHostOnCanvas: () => ({ focus() {} }),
}));

const { createDoomEngine } = await import("./doom.ts");

function setup() {
  boots.length = 0;
  finishBoot = null;
  const statuses: string[] = [];
  const canvas = { style: {} } as unknown as HTMLCanvasElement;
  const engine = createDoomEngine(canvas, {
    onStatus: (message) => statuses.push(message),
    onOverlay: () => {},
    onLocation: () => {},
    onTitle: () => {},
    onNewWindow: () => {},
  });
  return { engine, statuses };
}

test("DOOM boots with the load's policy, or the shareware episode without one", async () => {
  const { engine, statuses } = setup();
  const loading = engine.load({ url: "doom://host", doom: { extraArgs: ["-server"] } });
  expect(boots).toEqual([{ extraArgs: ["-server"], useUserWads: undefined }]);
  finishBoot!();
  await loading;
  expect(statuses).toEqual(["Ready"]);

  const second = setup();
  const bare = second.engine.load({ url: "doom://sp" });
  expect(boots).toEqual([{ extraArgs: [], useUserWads: undefined }]);
  finishBoot!();
  await bare;
});

test("DOOM runs once: a load while it boots waits, a load once it runs is refused", async () => {
  const { engine } = setup();
  const first = engine.load({ url: "doom://sp" });
  const during = engine.load({ url: "doom://join", doom: { extraArgs: ["-connect", "1"] } });
  finishBoot!();
  await Promise.all([first, during]);
  await engine.load({ url: "doom://host" });
  await engine.reload();
  expect(boots).toHaveLength(1);
});

test("DOOM's reload replays the last load after a failed boot; before any load it does nothing", async () => {
  const { engine } = setup();
  await engine.reload();
  expect(boots).toHaveLength(0);

  const failing = engine.load({ url: "doom://sp", doom: { extraArgs: ["-warp", "1"] } });
  failBoot!(new Error("wasm missing"));
  await expect(failing).rejects.toThrow("wasm missing");

  const again = engine.reload();
  expect(boots).toEqual([
    { extraArgs: ["-warp", "1"], useUserWads: undefined },
    { extraArgs: ["-warp", "1"], useUserWads: undefined },
  ]);
  finishBoot!();
  await again;
});

test("an unknown DOOM address is refused before anything boots", async () => {
  const { engine } = setup();
  await expect(engine.load({ url: "doom://deathmatch" })).rejects.toThrow(
    "unsupported DOOM mode: deathmatch",
  );
  expect(boots).toHaveLength(0);
});

test("disposing a running DOOM shuts the engine down", async () => {
  const { engine } = setup();
  const loading = engine.load({ url: "doom://sp" });
  finishBoot!();
  await loading;
  const before = shutdowns;
  engine.dispose();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(shutdowns).toBe(before + 1);
});
