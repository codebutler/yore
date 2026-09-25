// A made app's lifecycle mapping (F10), against a fake run: the registry's
// show/hide/isVisible/openFile/onQuit onto one Wrench run in "app" mode.
import { describe, expect, test } from "bun:test";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { madeAppInstance, type MadeAppDeps } from "./made-app.ts";
import { blankProject } from "./project-model.ts";
import type { RunCallbacks, RunHandle, RunInfo, RunState } from "./runtime.ts";

interface FakeRun {
  cb: RunCallbacks;
  info: RunInfo;
  wins: Window[];
  ended: boolean;
}

function harness(opts: { endAtStart?: string } = {}) {
  const runs: FakeRun[] = [];
  const log: string[] = [];
  const showing = new Set<Window>();
  const deps: MadeAppDeps = {
    startRun(_project, cb, info) {
      const run: FakeRun = { cb, info, wins: [], ended: false };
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
      } as unknown as RunHandle;
    },
    load: async () => ({ project: blankProject(), title: "Clock", path: "/Home/Library" }),
    quit: () => log.push("quit"),
    showWindow: (w) => {
      showing.add(w);
      log.push("raise");
    },
    hideWindow: (w) => {
      showing.delete(w);
      log.push("hide");
    },
    isShowing: (w) => showing.has(w),
    alert: async (message) => {
      log.push(`alert:${message}`);
    },
  };
  return { runs, log, showing, app: madeAppInstance("droplet:Clock", deps) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("made app lifecycle", () => {
  test("show starts one run in app mode under the app's own id", async () => {
    const h = harness();
    await h.app.show();
    expect(h.runs).toHaveLength(1);
    expect(h.runs[0]!.info).toEqual({
      app: "droplet:Clock",
      mode: "app",
      title: "Clock",
      path: "/Home/Library",
      placeKey: "droplet:Clock",
    });
  });

  test("a second launch while running raises the forms instead of a second run", async () => {
    const h = harness();
    await Promise.all([h.app.show(), h.app.show()]);
    expect(h.runs).toHaveLength(1);
    const win = {} as Window;
    h.runs[0]!.wins.push(win);
    await h.app.openFile({ path: "/x" });
    expect(h.runs).toHaveLength(1);
    expect(h.log).toEqual(["raise"]);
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
});
