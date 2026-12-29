import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import type { RetroLaunch, RetroSession } from "../../sdk/lib/retro.ts";
import { Canvas, IconGrid, Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import {
  bindFileSystem,
  type FileSystemHost,
} from "../../sdk/system/files/internal/files-binding.ts";
import { vfsAppDataFolder, vfsFolder } from "../../sdk/system/files/internal/vfs-folders.ts";

// A fake console session: the real one starts a libretro core in a worker.
const calls: string[] = [];
const session = {
  core: "fceumm",
  pause: () => calls.push("pause"),
  resume: () => calls.push("resume"),
  reset: () => calls.push("reset"),
  setMuted: (m: boolean) => calls.push(m ? "mute" : "unmute"),
  saveState: (n: number) => calls.push("save" + String(n)),
  loadState: (n: number) => calls.push("load" + String(n)),
  dispose: () => fixturePromise(() => {}),
};
let launchOverride:
  | ((canvas: Canvas, options: RetroLaunch) => Promise<RetroSession | null>)
  | null = null;
const launches: RetroLaunch[] = [];
const registration1 = mock.module("../../sdk/lib/retro.ts", () => ({
  startRetro: (canvas: Canvas, options: RetroLaunch) => {
    launches.push(options);
    return launchOverride ? launchOverride(canvas, options) : fixturePromise(() => session);
  },
}));
if (registration1) await registration1;
const { buildRetroView } = await import("./view.ts");
const { createRetroDriver } = await import("./retro-window.ts");

// The gallery lists /Home/Games and watches it; an empty filesystem is enough.
let readOverride: (() => Promise<Blob>) | null = null;
let unbind = () => {};
beforeAll(() => {
  unbind = bindFileSystem({
    folder: vfsFolder,
    appDataFolder: vfsAppDataFolder,
    list: () => fixturePromise(() => []),
    watch: () => ({ cancel() {} }),
    readBlob: () =>
      readOverride ? readOverride() : fixturePromise(() => new Blob([new Uint8Array(4)])),
    invalidate() {},
  } as unknown as FileSystemHost);
});
const environments: Array<ReturnType<typeof recordingEnvironment>> = [];
afterAll(() => {
  unbind();
  for (const host of environments) host.environment.dispose();
});

function recordingWindow(): Window {
  const root = new Window({ frame: { name: "retro-commands", noTitlebar: true, noResize: true } });
  const host = recordingEnvironment();
  environments.push(host);
  host.environment.mount(root);
  windowSystem(root).reveal(false);
  return root;
}

function build() {
  const win = recordingWindow();
  const view = buildRetroView(win);
  const driver = createRetroDriver(view);
  return { win, view, driver };
}

test("Retro declares its commands, About in the title list and the old toolbar", async () => {
  const { win, view, driver } = build();
  const spec: Array<[string, string, string, string[]]> = [
    ["retro.games", "Games", "gamepad", []],
    ["retro.open", "Open ROM…", "folder", ["mod+o"]],
    ["retro.pause", "Pause", "pause", []],
    ["retro.reset", "Reset", "reload", []],
    ["retro.save-state", "Save State", "download", []],
    ["retro.load-state", "Load State", "upload", []],
    ["retro.mute", "Mute", "volume-2", []],
    ["retro.about", "About Retro", "info-box", []],
  ];
  for (const [id, label, icon, chords] of spec) {
    const command = requiredFixtureValue(
      win.command(id),
      "Retro declares its commands, About in the title list and the old toolbar requires win.command(id)",
    );
    expect([id, command.getLabel(), command.getIcon(), command.getShortcuts()]).toEqual([
      id,
      label,
      icon,
      chords,
    ]);
  }
  expect(
    requiredFixtureValue(
      win.command("retro.about"),
      'Retro declares its commands, About in the title list and the old toolbar requires win.command("retro.about")',
    ).getGroup(),
  ).toBe("Help");
  expect(win.getTitleCommands()).toEqual(["retro.about"]);
  expect(win.toolbarEntries()).toEqual([
    "retro.games",
    "retro.open",
    "separator",
    "retro.pause",
    "retro.reset",
    "retro.save-state",
    "retro.load-state",
    "retro.mute",
  ]);
  // One command per chord.
  const seen = new Map<string, string>();
  for (const command of win.commands())
    for (const chord of command.getShortcuts()) {
      expect([chord, seen.get(chord)]).toEqual([chord, undefined]);
      seen.set(chord, command.id);
    }
  await driver.teardown();
  view.dispose();
});

test("with no game only Open ROM and About are available", async () => {
  const { win, view, driver } = build();
  const enabled = win
    .commands()
    .filter((c) => c.isEnabled())
    .map((c) => c.id);
  expect(enabled.sort()).toEqual(["retro.about", "retro.open"]);
  await driver.teardown();
  view.dispose();
});

test("a running game enables the controls; Pause and Mute toggle their labels and glyphs", async () => {
  const { win, view, driver } = build();
  calls.length = 0;
  await driver.loadRom({ path: "/Home/Games/mario.nes", origName: "mario.nes" });
  for (const id of ["games", "pause", "reset", "save-state", "load-state", "mute"])
    expect([
      id,
      requiredFixtureValue(
        win.command("retro." + id),
        'a running game enables the controls; Pause and Mute toggle their labels and glyphs requires win.command("retro." + id)',
      ).isEnabled(),
    ]).toEqual([id, true]);

  const pause = requiredFixtureValue(
    win.command("retro.pause"),
    'a running game enables the controls; Pause and Mute toggle their labels and glyphs requires win.command("retro.pause")',
  );
  pause.run();
  expect([pause.getLabel(), pause.getIcon()]).toEqual(["Resume", "play"]);
  pause.run();
  expect([pause.getLabel(), pause.getIcon()]).toEqual(["Pause", "pause"]);

  const mute = requiredFixtureValue(
    win.command("retro.mute"),
    'a running game enables the controls; Pause and Mute toggle their labels and glyphs requires win.command("retro.mute")',
  );
  mute.run();
  expect([mute.getLabel(), mute.getIcon()]).toEqual(["Unmute", "volume-x"]);
  mute.run();
  expect([mute.getLabel(), mute.getIcon()]).toEqual(["Mute", "volume-2"]);

  requiredFixtureValue(
    win.command("retro.reset"),
    'a running game enables the controls; Pause and Mute toggle their labels and glyphs requires win.command("retro.reset")',
  ).run();
  requiredFixtureValue(
    win.command("retro.save-state"),
    'a running game enables the controls; Pause and Mute toggle their labels and glyphs requires win.command("retro.save-state")',
  ).run();
  requiredFixtureValue(
    win.command("retro.load-state"),
    'a running game enables the controls; Pause and Mute toggle their labels and glyphs requires win.command("retro.load-state")',
  ).run();
  expect(calls).toEqual(["pause", "resume", "mute", "unmute", "reset", "save1", "load1"]);

  // Games returns to the gallery: the controls switch off again.
  requiredFixtureValue(
    win.command("retro.games"),
    'a running game enables the controls; Pause and Mute toggle their labels and glyphs requires win.command("retro.games")',
  ).run();
  expect(
    requiredFixtureValue(
      win.command("retro.pause"),
      'a running game enables the controls; Pause and Mute toggle their labels and glyphs requires win.command("retro.pause")',
    ).isEnabled(),
  ).toBe(false);
  expect(
    requiredFixtureValue(
      win.command("retro.games"),
      'a running game enables the controls; Pause and Mute toggle their labels and glyphs requires win.command("retro.games")',
    ).isEnabled(),
  ).toBe(false);
  await driver.teardown();
  view.dispose();
});

function deferred<T>() {
  const callbacks: { resolve?: (value: T) => void; reject?: (reason: unknown) => void } = {};
  const promise = new Promise<T>((resolve, reject) => {
    callbacks.resolve = resolve;
    callbacks.reject = reject;
  });
  return {
    promise,
    resolve: requiredFixtureValue(callbacks.resolve, "Deferred resolve is initialized"),
    reject: requiredFixtureValue(callbacks.reject, "Deferred reject is initialized"),
  };
}
async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 16; index++) await Promise.resolve();
}

test("Retro teardown aborts startup eagerly and joins the stale session's actual disposal", async () => {
  const startup = deferred<RetroSession>();
  const disposal = deferred<undefined>();
  let disposals = 0;
  const lateSession: RetroSession = {
    ...session,
    dispose() {
      expect(this).toBe(lateSession);
      disposals++;
      return disposal.promise;
    },
  };
  launchOverride = () => startup.promise;
  const { view, driver } = build();
  try {
    const loading = driver.loadRom({ path: "/Home/Games/late.nes", origName: "late.nes" });
    await flushMicrotasks();
    const launch = requiredFixtureValue(launches.at(-1), "Startup was admitted");
    expect(launch.signal.aborted).toBe(false);
    const completion = driver.teardown();
    expect(driver.teardown()).toBe(completion);
    expect(launch.signal.aborted).toBe(true);
    let settled = false;
    const observed = completion.then(() => {
      settled = true;
    });
    startup.resolve(lateSession);
    await loading;
    await flushMicrotasks();
    expect(disposals).toBe(1);
    expect(settled).toBe(false);
    disposal.resolve(undefined);
    await observed;
    expect(settled).toBe(true);
    expect(disposals).toBe(1);
  } finally {
    launchOverride = null;
    startup.resolve(lateSession);
    disposal.resolve(undefined);
    await driver.teardown();
    view.dispose();
  }
});

test("Retro teardown preserves the exact running session disposal rejection", async () => {
  const disposal = deferred<undefined>();
  const marker = { kind: "native-save-failure" };
  launchOverride = () => fixturePromise(() => ({ ...session, dispose: () => disposal.promise }));
  const { view, driver } = build();
  try {
    await driver.loadRom({ path: "/Home/Games/save.nes", origName: "save.nes" });
    const completion = driver.teardown();
    const observed = completion.then(
      () => undefined,
      (error: unknown) => error,
    );
    disposal.reject(marker);
    expect(await observed).toBe(marker);
    expect(driver.teardown()).toBe(completion);
  } finally {
    launchOverride = null;
    view.dispose();
  }
});

test("Retro preserves native filename getter receivers, precedence and conversion timing", async () => {
  const hints: string[] = [];
  const reads: string[] = [];
  const originalName = {
    [Symbol.toPrimitive](hint: string) {
      expect(this).toBe(originalName);
      hints.push(hint);
      return "MARIO.NES";
    },
  };
  const entry = {
    get origName() {
      expect(this).toBe(entry);
      reads.push("origName");
      return originalName;
    },
    get name() {
      throw new Error("origName must take precedence over name");
    },
    get label() {
      throw new Error("origName must take precedence over label");
    },
    path: "/Home/Games/mario.nes",
  };
  const { view, driver } = build();
  try {
    await driver.loadRom(entry);
    expect(reads).toEqual(["origName", "origName", "origName"]);
    expect(hints).toEqual(["string", "string", "string", "string"]);
    expect(requiredFixtureValue(launches.at(-1), "ROM launched").fileName).toBe("mario.nes");
  } finally {
    await driver.teardown();
    view.dispose();
  }
});

test("Retro retains a raw metadata getter failure and refuses load after teardown", async () => {
  const marker = { source: "metadata getter" };
  const { view, driver } = build();
  try {
    const before = launches.length;
    const loading = driver.loadRom({
      get origName() {
        // Deliberately model a native metadata getter that throws a raw value.
        // oxlint-disable-next-line typescript/only-throw-error
        throw marker;
      },
    });
    expect(
      await loading.then(
        () => undefined,
        (error: unknown) => error,
      ),
    ).toBe(marker);
    await driver.teardown();
    await driver.loadRom({
      get origName() {
        throw new Error("Disposed metadata must not be read");
      },
    });
    expect(launches.length).toBe(before);
  } finally {
    await driver.teardown();
    view.dispose();
  }
});

test("Retro joins an admitted read without launching a game after teardown", async () => {
  const reading = deferred<Blob>();
  readOverride = () => reading.promise;
  const { view, driver } = build();
  try {
    const before = launches.length;
    const loading = driver.loadRom({ path: "/Home/Games/reading.nes", origName: "reading.nes" });
    const completion = driver.teardown();
    let settled = false;
    const observed = completion.then(() => {
      settled = true;
    });
    await flushMicrotasks();
    expect(settled).toBe(false);
    reading.resolve(new Blob([new Uint8Array([1, 2, 3])]));
    await loading;
    await observed;
    expect(launches.length).toBe(before);
    expect(settled).toBe(true);
  } finally {
    readOverride = null;
    reading.resolve(new Blob());
    await driver.teardown();
    view.dispose();
  }
});

test("Retro admits consumed catalog fields and retains supported rows beside malformed rows", async () => {
  const fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify([
        null,
        { kind: "rom", name: 17 },
        { kind: "rom", name: "supported.nes", title: "Supported title", file: { opaque: true } },
        { kind: "document", name: "ignored.nes" },
        { kind: "rom", name: "unsupported.txt" },
      ]),
    ),
  );
  const { view, driver } = build();
  try {
    await flushMicrotasks();
    const stage = requiredFixtureValue(view.handle.stageHost.childNodes[0], "Gallery stage exists");
    const gallery = requiredFixtureValue(stage.childNodes[0], "Gallery exists");
    const grid = gallery.childNodes.find((child) => child instanceof IconGrid);
    expect(
      requiredFixtureValue(grid, "Gallery grid exists").tileWidget("/Home/Games/supported.nes"),
    ).toBeDefined();
    expect(
      requiredFixtureValue(grid, "Gallery grid exists").tileWidget("/Home/Games/ignored.nes"),
    ).toBeUndefined();
    expect(
      requiredFixtureValue(grid, "Gallery grid exists").tileWidget("/Home/Games/unsupported.txt"),
    ).toBeUndefined();
  } finally {
    await driver.teardown();
    view.dispose();
    fetchMock.mockRestore();
  }
});
