import { requiredProperty as requiredFixtureProperty } from "../../std/testing/required.ts";
import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
// A made app's lifecycle mapping (F10), against a fake run: the registry's
// show/hide/isVisible/openFile/onQuit onto one Wrench run in "app" mode.
import { describe, expect, test } from "bun:test";
import type { Window } from "../../gui/toolkit.ts";
import { madeAppInstance, madeVisualInstance, type MadeAppDeps } from "./made-app.ts";
import { blankProject, type AppFileAction } from "./project-model.ts";
import type { RunCallbacks, RunHandle, RunInfo, RunState } from "./runtime.ts";
import type { ProgramIntent } from "../../system/program/internal/program.ts";

interface FakeRun {
  cb: RunCallbacks;
  info: RunInfo;
  wins: Window[];
  ended: boolean;
  intents: ProgramIntent[];
}

function harness(
  opts: {
    endAtStart?: string;
    launch?: "raise" | "new-window";
    file?: string;
    libraries?: Record<string, string>;
    fileActions?: readonly AppFileAction[];
  } = {},
) {
  const runs: FakeRun[] = [];
  const log: string[] = [];
  const showing = new Set<Window>();
  const deps: MadeAppDeps = {
    startRun(_project, cb, info) {
      const run: FakeRun = { cb, info, wins: [], ended: false, intents: [] };
      runs.push(run);
      let held = info.background === true;
      const state = (s: RunState) => {
        cb.state(s);
      };
      if (opts.endAtStart) {
        cb.output({ kind: "error", text: opts.endAtStart });
        run.ended = true;
        state("ended");
      } else state("running");
      return {
        state: () => (run.ended ? "ended" : "running"),
        windows: () => run.wins,
        end() {
          if (run.ended) return;
          run.ended = true;
          log.push("end");
          state("ended");
        },
        deliver(intent: ProgramIntent) {
          run.intents.push(intent);
        },
        begin() {
          if (!held || run.ended) return false;
          held = false;
          log.push("begin");
          return true;
        },
        raise() {
          for (const w of run.wins) showing.add(w);
          log.push("raise");
        },
        newWindow() {
          log.push("new window");
        },
      } as unknown as RunHandle;
    },
    load: () => {
      return fixturePromise(() => {
        const project = blankProject();
        const app = {
          ...project.project.app,
          launch: opts.launch ?? "raise",
          fileActions: opts.fileActions ?? [],
        };
        return {
          project: { ...project, project: { ...project.project, app } },
          title: "Clock",
          path: "/Home/Library",
          ...(opts.file ? { file: opts.file } : {}),
          ...(opts.libraries ? { libraries: opts.libraries } : {}),
        };
      });
    },
    quit: () => log.push("quit"),
    isSelf: (e) => e.appId === "droplet:Clock" || e.id === "own",
    hideWindow: (w) => {
      showing.delete(w);
      log.push("hide");
    },
    isShowing: (w) => showing.has(w),
    alert: (message) => {
      return fixturePromise(() => {
        log.push(`alert:${message}`);
      });
    },
  };
  return {
    runs,
    log,
    showing,
    deps,
    app: madeAppInstance("droplet:Clock", deps),
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("made app lifecycle", () => {
  test("show starts one run in app mode under the app's own id", async () => {
    const h = harness();
    await h.app.show();
    expect(h.runs).toHaveLength(1);
    const { readLibrary, ...info } = h.runs[0].info;
    expect(info).toEqual({
      app: "droplet:Clock",
      mode: "app",
      title: "Clock",
      path: "/Home/Library",
      placeKey: "droplet:Clock",
    });
    expect(
      await requireFixture(
        readLibrary,
        "made-app.test.ts:111: expected readLibrary",
      )("/Home/Lib/x.wrench"),
    ).toBeNull();
  });

  test("the run reads only the libraries the app was made with", async () => {
    const h = harness({
      file: "/Home/Documents/Clock.wrench",
      libraries: { "/Home/Lib/time.wrench": "version: 8" },
    });
    await h.app.show();
    const info = h.runs[0].info;
    // Relative imports resolve against the project's file, not the Droplets copy.
    expect(info.file).toBe("/Home/Documents/Clock.wrench");
    expect(
      await requiredFixtureProperty(
        info,
        "readLibrary",
        "Missing test capability: readLibrary",
      ).readLibrary("/Home/Lib/time.wrench"),
    ).toBe("version: 8");
    expect(
      await requiredFixtureProperty(
        info,
        "readLibrary",
        "Missing test capability: readLibrary",
      ).readLibrary("/Home/Lib/other.wrench"),
    ).toBeNull();
  });

  test("a second launch while running raises the forms instead of a second run", async () => {
    const h = harness();
    await Promise.all([h.app.show(), h.app.show()]);
    expect(h.runs).toHaveLength(1);
    const win = {} as Window;
    h.runs[0].wins.push(win);
    await h.app.openFile({ id: "own", path: "/Home/Library/Scripts/Droplets/Clock.wrench" });
    expect(h.runs).toHaveLength(1);
    expect(h.log).toEqual(["raise"]);
    expect(h.runs[0].intents).toEqual([{ kind: "launch" }]);
    expect(h.app.isVisible()).toBe(true);
    h.app.hide();
    expect(h.app.isVisible()).toBe(false);
  });

  test("the run ending (its last form unloaded) quits the app", async () => {
    const h = harness();
    await h.app.show();
    h.runs[0].ended = true;
    h.runs[0].cb.state("ended");
    await flush();
    expect(h.log).toEqual(["quit"]);
  });

  test("onQuit ends the run and does not quit a second time", async () => {
    const h = harness();
    await h.app.show();
    await h.app.onQuit();
    await flush();
    expect(h.log).toEqual(["end"]);
  });

  test("a run that never started says why, then quits", async () => {
    const h = harness({ endAtStart: "Compile error (Window1, line 3): Expect ')'." });
    await h.app.show();
    await flush();
    expect(h.log).toEqual(["alert:Compile error (Window1, line 3): Expect ')'.", "quit"]);
  });

  test("a started run that stopped with no error sheet says why, then quits (#2894)", async () => {
    // The VM's thread died after the form was up (a drawing host refused
    // its canvas): the run had started, so it once ended without a word.
    const h = harness();
    await h.app.show();
    h.runs[0].cb.output({ kind: "error", text: "an error the sheet already showed" });
    h.runs[0].cb.output({ kind: "error", text: "The program stopped: refused", stopped: true });
    h.runs[0].ended = true;
    h.runs[0].cb.state("ended");
    await flush();
    expect(h.log).toEqual(["alert:The program stopped: refused", "quit"]);
  });

  test("after it quits, the next launch starts a fresh run", async () => {
    const h = harness();
    await h.app.show();
    h.runs[0].ended = true;
    h.runs[0].cb.state("ended");
    await h.app.show();
    expect(h.runs).toHaveLength(2);
  });

  test("a document opens in the running program (starting it first)", async () => {
    const h = harness();
    await h.app.openFile({ id: "n1", path: "/Home/Documents/a.note" });
    expect(h.runs).toHaveLength(1);
    await h.app.openFile({ id: "n2", path: "/Home/Documents/b.note" });
    expect(h.runs).toHaveLength(1);
    expect(h.runs[0].intents).toEqual([
      { kind: "open", paths: ["/Home/Documents/a.note"] },
      { kind: "open", paths: ["/Home/Documents/b.note"] },
    ]);
    // Its own /Apps entry is a launch, not a document.
    await h.app.openFile({ appId: "droplet:Clock", path: "/Apps/Clock.app" });
    expect(h.runs[0].intents.at(-1)).toEqual({ kind: "launch" });
  });

  test("a URL for its scheme reaches the program", async () => {
    const h = harness();
    await h.app.openUrl("notes:new?x=1", { scheme: "notes", rest: "new?x=1" });
    await h.app.openUrl("Notes:open");
    expect(h.runs[0].intents).toEqual([
      { kind: "url", url: "notes:new?x=1", scheme: "notes", rest: "new?x=1" },
      { kind: "url", url: "Notes:open", scheme: "notes", rest: "open" },
    ]);
  });

  test("a file action reaches the program with its file (starting it first)", async () => {
    const h = harness();
    await h.app.runFileAction("subscribe", { entry: { path: "/Neighbors/Bob/Shared/team.ics" } });
    await h.app.runFileAction("subscribe", { entry: {} });
    expect(h.runs).toHaveLength(1);
    expect(h.runs[0].intents).toEqual([
      { kind: "action", action: "subscribe", path: "/Neighbors/Bob/Shared/team.ics" },
    ]);
  });

  const EXTRACT: AppFileAction = {
    id: "extract",
    label: "Extract",
    icon: "archive",
    match: [{ ext: ["zip"] }],
    background: true,
  };
  const zip = { entry: { path: "/Home/a.zip" } };

  test("an action marked background starts the program with its startup object held", async () => {
    const h = harness({
      fileActions: [EXTRACT, { ...EXTRACT, id: "show", background: undefined }],
    });
    await h.app.runFileAction("extract", zip);
    expect(h.runs[0].info.background).toBe(true);
    expect(h.runs[0].intents).toEqual([{ kind: "action", action: "extract", path: "/Home/a.zip" }]);
    // Another one meanwhile: the same run, still held.
    await h.app.runFileAction("extract", zip);
    expect([h.runs.length, h.runs[0].intents.length, h.log]).toEqual([1, 2, []]);
    // An action that shows the app launches it.
    await h.app.runFileAction("show", zip);
    expect([h.runs.length, h.log]).toEqual([1, ["begin"]]);
  });

  test("an action not marked background starts the whole program", async () => {
    const h = harness({ fileActions: [{ ...EXTRACT, background: undefined }] });
    await h.app.runFileAction("extract", zip);
    expect(h.runs[0].info.background).toBeUndefined();
    expect(h.log).toEqual([]);
  });

  test("launched while a background action runs, the same run shows its startup object once", async () => {
    const h = harness({ fileActions: [EXTRACT] });
    await h.app.runFileAction("extract", zip);
    await h.app.show();
    expect([h.runs.length, h.log]).toEqual([1, ["begin"]]);
    // From then on it is a running program like any other.
    await h.app.show();
    expect(h.log).toEqual(["begin", "raise"]);
    await h.app.runFileAction("extract", zip);
    expect(h.runs).toHaveLength(1);
  });

  test("a file opened while a background action runs reaches the program before it starts up", async () => {
    const h = harness({ fileActions: [EXTRACT] });
    await h.app.runFileAction("extract", zip);
    await h.app.openFile({ id: "n1", path: "/Home/b.zip" });
    expect(h.runs[0].intents.at(-1)).toEqual({ kind: "open", paths: ["/Home/b.zip"] });
    expect(h.log).toEqual(["begin"]);
  });

  test('Launch "new window": a relaunch opens a new copy instead of raising', async () => {
    const h = harness({ launch: "new-window" });
    await h.app.show();
    await h.app.show();
    expect(h.log).toEqual(["new window"]);
    expect(h.runs[0].intents).toEqual([{ kind: "launch" }]);
  });
});

describe("made visual lifecycle (G5)", () => {
  test("start is active at once and starts one run shown full-desktop as its kind", async () => {
    const h = harness();
    const wallpaper = madeVisualInstance("droplet:Clock", "wallpaper", h.deps);
    wallpaper.start();
    // Before the project has even loaded: a second start and the
    // wallpaper picker's poll see it running.
    expect(wallpaper.isActive()).toBe(true);
    wallpaper.start();
    await flush();
    expect(h.runs).toHaveLength(1);
    const desktop = requireFixture(
      h.runs[0].info.desktop,
      "made-app.test.ts:218: expected h.runs[0].info.desktop",
    );
    expect(desktop.kind).toBe("wallpaper");
  });

  test("stop ends the run once; the registry's stop after it is a no-op", async () => {
    const h = harness();
    const saver = madeVisualInstance("droplet:Clock", "saver", h.deps);
    saver.start();
    await flush();
    await saver.stop();
    await saver.stop();
    expect(saver.isActive()).toBe(false);
    expect(h.log).toEqual(["end"]);
  });

  test("the run ending by itself quits the app", async () => {
    const h = harness();
    const wallpaper = madeVisualInstance("droplet:Clock", "wallpaper", h.deps);
    wallpaper.start();
    await flush();
    h.runs[0].cb.state("ended");
    await flush();
    expect(wallpaper.isActive()).toBe(false);
    expect(h.log).toEqual(["quit"]);
  });

  test("stopped before the project loads, it never starts a run", async () => {
    const h = harness();
    const wallpaper = madeVisualInstance("droplet:Clock", "wallpaper", h.deps);
    wallpaper.start();
    await wallpaper.stop();
    await flush();
    expect(h.runs).toHaveLength(0);
  });
});
