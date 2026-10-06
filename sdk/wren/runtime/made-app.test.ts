// A made app's lifecycle mapping (F10), against a fake run: the registry's
// show/hide/isVisible/openFile/onQuit onto one Wrench run in "app" mode.
import { describe, expect, test } from "bun:test";
import type { Window } from "../../gui/toolkit.ts";
import {
  builtInProgram,
  madeAppInstance,
  madeVisualInstance,
  type MadeAppDeps,
} from "./made-app.ts";
import { blankProject } from "./project-model.ts";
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
    pointer?: "own" | "desktop";
    file?: string;
    libraries?: Record<string, string>;
  } = {},
) {
  const runs: FakeRun[] = [];
  const log: string[] = [];
  const showing = new Set<Window>();
  const deps: MadeAppDeps = {
    startRun(_project, cb, info) {
      const run: FakeRun = { cb, info, wins: [], ended: false, intents: [] };
      runs.push(run);
      const state = (s: RunState) => cb.state(s);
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
        raise() {
          for (const w of run.wins) showing.add(w);
          log.push("raise");
        },
        newWindow() {
          log.push("new window");
        },
      } as unknown as RunHandle;
    },
    load: async () => {
      const project = blankProject();
      const app = {
        ...project.project.app,
        launch: opts.launch ?? "raise",
        pointer: opts.pointer ?? "own",
      };
      return {
        project: { ...project, project: { ...project.project, app } },
        title: "Clock",
        path: "/Home/Library",
        ...(opts.file ? { file: opts.file } : {}),
        ...(opts.libraries ? { libraries: opts.libraries } : {}),
      };
    },
    quit: () => log.push("quit"),
    isSelf: (e) => e.appId === "droplet:Clock" || e.id === "own",
    hideWindow: (w) => {
      showing.delete(w);
      log.push("hide");
    },
    isShowing: (w) => showing.has(w),
    alert: async (message) => {
      log.push(`alert:${message}`);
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
    const { readLibrary, ...info } = h.runs[0]!.info;
    expect(info).toEqual({
      app: "droplet:Clock",
      mode: "app",
      title: "Clock",
      path: "/Home/Library",
      placeKey: "droplet:Clock",
    });
    expect(await readLibrary!("/Home/Lib/x.wrench")).toBeNull();
  });

  test("the run reads only the libraries the app was made with", async () => {
    const h = harness({
      file: "/Home/Documents/Clock.wrench",
      libraries: { "/Home/Lib/time.wrench": "version: 8" },
    });
    await h.app.show();
    const info = h.runs[0]!.info;
    // Relative imports resolve against the project's file, not the Droplets copy.
    expect(info.file).toBe("/Home/Documents/Clock.wrench");
    expect(await info.readLibrary!("/Home/Lib/time.wrench")).toBe("version: 8");
    expect(await info.readLibrary!("/Home/Lib/other.wrench")).toBeNull();
  });

  test("a second launch while running raises the forms instead of a second run", async () => {
    const h = harness();
    await Promise.all([h.app.show(), h.app.show()]);
    expect(h.runs).toHaveLength(1);
    const win = {} as Window;
    h.runs[0]!.wins.push(win);
    await h.app.openFile({ id: "own", path: "/Home/Library/Scripts/Droplets/Clock.wrench" });
    expect(h.runs).toHaveLength(1);
    expect(h.log).toEqual(["raise"]);
    expect(h.runs[0]!.intents).toEqual([{ kind: "launch" }]);
    expect(h.app.isVisible()).toBe(true);
    h.app.hide();
    expect(h.app.isVisible()).toBe(false);
  });

  test("the run ending (its last form unloaded) quits the app", async () => {
    const h = harness();
    await h.app.show();
    h.runs[0]!.ended = true;
    h.runs[0]!.cb.state("ended");
    await flush();
    expect(h.log).toEqual(["quit"]);
  });

  test("onQuit ends the run and does not quit a second time", async () => {
    const h = harness();
    await h.app.show();
    h.app.onQuit();
    await flush();
    expect(h.log).toEqual(["end"]);
  });

  test("a run that never started says why, then quits", async () => {
    const h = harness({ endAtStart: "Compile error (Form1, line 3): Expect ')'." });
    await h.app.show();
    await flush();
    expect(h.log).toEqual(["alert:Compile error (Form1, line 3): Expect ')'.", "quit"]);
  });

  test("after it quits, the next launch starts a fresh run", async () => {
    const h = harness();
    await h.app.show();
    h.runs[0]!.ended = true;
    h.runs[0]!.cb.state("ended");
    await h.app.show();
    expect(h.runs).toHaveLength(2);
  });

  test("a document opens in the running program (starting it first)", async () => {
    const h = harness();
    await h.app.openFile({ id: "n1", path: "/Home/Documents/a.note" });
    expect(h.runs).toHaveLength(1);
    await h.app.openFile({ id: "n2", path: "/Home/Documents/b.note" });
    expect(h.runs).toHaveLength(1);
    expect(h.runs[0]!.intents).toEqual([
      { kind: "open", paths: ["/Home/Documents/a.note"] },
      { kind: "open", paths: ["/Home/Documents/b.note"] },
    ]);
    // Its own /Apps entry is a launch, not a document.
    await h.app.openFile({ appId: "droplet:Clock", path: "/Apps/Clock.app" });
    expect(h.runs[0]!.intents.at(-1)).toEqual({ kind: "launch" });
  });

  test("a URL for its scheme reaches the program", async () => {
    const h = harness();
    await h.app.openUrl("notes:new?x=1", { scheme: "notes", rest: "new?x=1" });
    await h.app.openUrl("Notes:open");
    expect(h.runs[0]!.intents).toEqual([
      { kind: "url", url: "notes:new?x=1", scheme: "notes", rest: "new?x=1" },
      { kind: "url", url: "Notes:open", scheme: "notes", rest: "open" },
    ]);
  });

  test('Launch "new window": a relaunch opens a new copy instead of raising', async () => {
    const h = harness({ launch: "new-window" });
    await h.app.show();
    await h.app.show();
    expect(h.log).toEqual(["new window"]);
    expect(h.runs[0]!.intents).toEqual([{ kind: "launch" }]);
  });
});

describe("made visual lifecycle (G5)", () => {
  test("start is active at once and starts one run shown full-desktop as its kind", async () => {
    const h = harness();
    const game = madeVisualInstance("droplet:Clock", "game", h.deps);
    game.start();
    // Before the project has even loaded: a second start and the
    // wallpaper picker's poll see it running.
    expect(game.isActive()).toBe(true);
    game.start();
    await flush();
    expect(h.runs).toHaveLength(1);
    const desktop = h.runs[0]!.info.desktop!;
    expect(desktop.kind).toBe("game");
    // Escape leaves through the registry (quitApp), which stops it.
    desktop.onExit();
    expect(h.log).toEqual(["quit"]);
  });

  test("a game that leaves the pointer to the desktop says so to its layer (B4)", async () => {
    const own = harness();
    madeVisualInstance("droplet:Clock", "game", own.deps).start();
    await flush();
    expect(own.runs[0]!.info.desktop!.pointer).toBe("own");
    const through = harness({ pointer: "desktop" });
    madeVisualInstance("droplet:Clock", "game", through.deps).start();
    await flush();
    expect(through.runs[0]!.info.desktop!.pointer).toBe("desktop");
  });

  test("stop ends the run once; the registry's stop after it is a no-op", async () => {
    const h = harness();
    const saver = madeVisualInstance("droplet:Clock", "saver", h.deps);
    saver.start();
    await flush();
    saver.stop();
    saver.stop();
    expect(saver.isActive()).toBe(false);
    expect(h.log).toEqual(["end"]);
  });

  test("the run ending by itself quits the app", async () => {
    const h = harness();
    const wallpaper = madeVisualInstance("droplet:Clock", "wallpaper", h.deps);
    wallpaper.start();
    await flush();
    h.runs[0]!.cb.state("ended");
    await flush();
    expect(wallpaper.isActive()).toBe(false);
    expect(h.log).toEqual(["quit"]);
  });

  test("stopped before the project loads, it never starts a run", async () => {
    const h = harness();
    const game = madeVisualInstance("droplet:Clock", "game", h.deps);
    game.start();
    game.stop();
    await flush();
    expect(h.runs).toHaveLength(0);
  });
});

describe("a built-in made app (B1)", () => {
  test("its program is the project beside its manifest, under the manifest's label", async () => {
    const url = new URL("../../../test-fixtures/built-in-app/greeter.wrench", import.meta.url).href;
    const program = await builtInProgram(url, "Greeter", "/Apps/Accessories")();
    expect(program.title).toBe("Greeter");
    expect(program.path).toBe("/Apps/Accessories");
    expect(program.project.project.app.scheme).toBe("greeter");
    expect(program.project.forms.map((f) => f.doc.form.name)).toEqual(["Greeter"]);
  });
  test("its resources are the files beside its project", async () => {
    const url = new URL("../../../test-fixtures/built-in-app/greeter.wrench", import.meta.url).href;
    const program = await builtInProgram(url, "Greeter", "/Apps")();
    const help = new TextDecoder().decode(await program.resource!("help.md"));
    expect(help).toContain("# Greeter");
    await expect(program.resource!("gone.mid")).rejects.toThrow("There is no gone.mid");
  });
  test("a project that is not there says so", async () => {
    const url = new URL("../../../test-fixtures/built-in-app/missing.wrench", import.meta.url).href;
    await expect(builtInProgram(url, "Gone", "/Apps")()).rejects.toThrow(/missing\.wrench/);
  });
  test("a project with entries runs the entry's own startup form", async () => {
    const url = new URL("../../../test-fixtures/built-in-app/twins.wrench", import.meta.url).href;
    const desk = await builtInProgram(url, "Twin", "/Apps", "twin")();
    expect(desk.project.project.startup).toBe("f_desk");
    const win = await builtInProgram(url, "Twin", "/Apps", "twin-app")();
    expect(win.project.project.startup).toBe("f_win");
    await expect(builtInProgram(url, "Twin", "/Apps", "other")()).rejects.toThrow(
      'it has no entry "other"',
    );
  });
});
