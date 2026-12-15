// Window lifecycle tests: Load, Unload, show, showDialog, hide, close,
// startPosition, and §2.5 lifetime-end (no answer, no Unload).

import { afterEach, describe, expect, test } from "bun:test";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { recordingEnvironment } from "../../test-environment.ts";
import { attachHostServices, memoryWidgetState } from "../host-services.ts";
import { createSandboxEnvironment } from "../sandbox-environment.ts";
import { windowsKeptOpen } from "../window-presenter.ts";
import { windowSystem } from "../window-system.ts";
import { Window } from "./window.ts";

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("Window lifecycle", () => {
  const host = recordingEnvironment();
  const env = host.environment;
  const shown = host.windows.presented;
  afterEach(() => {
    shown.length = 0;
  });

  test("Load runs once in order with arg; close runs Unload and answers showDialog", async () => {
    const log: string[] = [];
    const win = new Window()
      .onLoad(async (arg) => {
        log.push(`load1:${JSON.stringify(arg)}`);
        await settle();
        log.push("load1:done");
      })
      .onLoad((arg) => {
        log.push(`load2:${JSON.stringify(arg)}`);
      })
      .onUnload(async () => {
        log.push("unload1");
        await settle();
        log.push("unload1:done");
      });

    const answer = win.showDialog({ id: 42 }, null, env);
    await settle();
    await settle();
    expect(win.isLoaded()).toBe(true);
    expect(win.isDialog()).toBe(true);
    expect(shown).toHaveLength(1);
    expect(shown[0].request).toMatchObject({ sheet: false, modal: true, center: true });

    const closing = win.close({ saved: true });
    expect(win.isClosed()).toBe(true);
    await closing;
    expect(await answer).toEqual({ saved: true });
    expect(win.isLoaded()).toBe(false);
    expect(win.isDialog()).toBe(false);
    expect(log).toEqual([
      'load1:{"id":42}',
      "load1:done",
      'load2:{"id":42}',
      "unload1",
      "unload1:done",
    ]);
  });

  test("startPosition defaults to auto and switches to center", async () => {
    await new Window().show(null, undefined, undefined, undefined, env);
    await new Window().startPosition("center").show(null, undefined, undefined, undefined, env);
    expect(shown[0].request.center).toBe(false);
    expect(shown[1].request.center).toBe(true);
  });

  test("show() validates window host synchronously even when Load handlers are registered", () => {
    let loaded = false;
    const win = new Window().onLoad(() => {
      loaded = true;
    });
    expect(() => win.show()).toThrow("no window host");
    expect(loaded).toBe(false);
  });

  test("hide() conceals through host while staying loaded", async () => {
    const hidden: Window[] = [];
    const desk = recordingEnvironment(320, true, { host: null });
    attachHostServices(desk.environment, {
      windows: {
        present: (w) => void desk.environment.mount(w),
        hide: (w) => void hidden.push(w),
      },
      widgetState: memoryWidgetState(),
    });
    const win = await new Window().show(null, undefined, undefined, undefined, desk.environment);
    win.hide();
    expect(hidden).toEqual([win]);
    expect(win.isLoaded()).toBe(true);
    expect(win.isClosed()).toBe(false);
    win.dispose();
    desk.environment.dispose();
  });

  test("program lifetime ending leaves without running Unload or answering showDialog (§2.5)", async () => {
    const lifetime = new AbortController();
    let unloaded = 0;
    let answered = false;
    const dialog = new Window().onUnload(() => {
      unloaded++;
    });
    const answer = dialog.showDialog(null, null, env, undefined, undefined, lifetime.signal);
    void answer.then(() => {
      answered = true;
    });
    await settle();
    expect(windowsKeptOpen(lifetime.signal)).toBe(1);
    lifetime.abort();
    await settle();
    await settle();
    expect(windowsKeptOpen(lifetime.signal)).toBe(0);
    expect(unloaded).toBe(0);
    expect(answered).toBe(false);
    expect(dialog.isClosed()).toBe(true);
  });

  test("showDialog with an already-aborted lifetime signal opens nothing and never answers", async () => {
    const lifetime = new AbortController();
    lifetime.abort();
    let loaded = false;
    let answered = false;
    const dialog = new Window().onLoad(() => {
      loaded = true;
    });
    void dialog.showDialog(null, null, env, undefined, undefined, lifetime.signal).then(() => {
      answered = true;
    });
    await settle();
    expect(loaded).toBe(false);
    expect(shown).toHaveLength(0);
    expect(answered).toBe(false);
  });

  test("a code-built window keeps its program alive and closes when that lifetime ends", async () => {
    const lifetime = new AbortController();
    const form = await new Window().show(null, lifetime.signal, undefined, undefined, env);
    expect(windowsKeptOpen(lifetime.signal)).toBe(1);
    const formClose = form.close();
    expect(windowsKeptOpen(lifetime.signal)).toBe(0);
    const next = await new Window().show(null, lifetime.signal, undefined, undefined, env);
    expect(windowsKeptOpen(lifetime.signal)).toBe(1);
    lifetime.abort();
    expect(windowsKeptOpen(lifetime.signal)).toBe(0);
    expect(() => next.show(null, undefined, undefined, undefined, env)).toThrow("closed");
    expect(() => new Window().show(null, lifetime.signal, undefined, undefined, env)).toThrow(
      "has ended",
    );
    await formClose;
  });

  test("Load runs once, with its argument; close runs Unload and ends the window", async () => {
    const seen: string[] = [];
    const form = new Window()
      .onLoad((arg) => void seen.push(`load ${JSON.stringify(arg)}`))
      .onUnload(() => seen.push("unload"));
    expect([form.isClosed(), form.isActive(), form.isMinimized(), form.isVisible()]).toEqual([
      false,
      false,
      false,
      false,
    ]);
    await form.load(3);
    await form.load(4);
    expect(form.isLoaded()).toBe(true);
    const formClose = form.close();
    expect(form.isClosed()).toBe(true);
    const formCloseAgain = form.close();
    expect(seen).toEqual(["load 3", "unload"]);
    expect(form.isLoaded()).toBe(false);
    await form.load();
    expect(form.isLoaded()).toBe(false);
    await formClose;
    await formCloseAgain;
  });

  test("close() waits for an async Unload handler, and a failing one still closes the window", async () => {
    const seen: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const form = new Window()
      .onUnload(async () => {
        seen.push("first begins");
        await gate;
        throw new Error("cannot save");
      })
      .onUnload(() => void seen.push("second"));
    await form.load();
    const closing = form.close();
    await settle();
    expect(seen).toEqual(["first begins"]);
    expect([form.isClosed(), form.isLoaded()]).toEqual([true, true]);
    expect(() => form.show(null, undefined, undefined, undefined, env)).toThrow(
      "the window was closed",
    );
    await Promise.resolve();
    const again = form.close();
    release();
    expect(closing).rejects.toThrow("Unload failed");
    await Promise.resolve();
    expect(again).rejects.toThrow("Unload failed");
    await Promise.resolve();
    expect(seen).toEqual(["first begins", "second"]);
    expect([form.isClosed(), form.isLoaded()]).toEqual([true, false]);
  });

  test("Load handlers run one after another, an async one finishing before the next", async () => {
    const seen: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const form = new Window()
      .onLoad(async () => {
        seen.push("first begins");
        await gate;
        seen.push("first ends");
      })
      .onLoad(() => void seen.push("second"));
    const loading = form.load();
    await settle();
    expect(seen).toEqual(["first begins"]);
    release();
    await loading;
    expect(seen).toEqual(["first begins", "first ends", "second"]);
  });

  test("show() waits for an async Load before the window appears, and settles once it is on the desktop", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let mounted!: () => void;
    const desk = recordingEnvironment(320, true, { host: null });
    const presented: Window[] = [];
    attachHostServices(desk.environment, {
      windows: {
        present: (win) => {
          presented.push(win);
          return new Promise<void>((resolve) => (mounted = resolve));
        },
      },
      widgetState: memoryWidgetState(),
    });
    const form = new Window().onLoad(async () => {
      await gate;
    });
    let done = false;
    const showing = form.show(null, undefined, undefined, undefined, desk.environment).then(() => {
      done = true;
    });
    await settle();
    expect(presented).toEqual([]);
    release();
    await settle();
    expect(presented).toEqual([form]);
    expect(done).toBe(false);
    mounted();
    await showing;
    expect(done).toBe(true);
  });

  test("a Load that fails leaves the window unshown, and show() and showDialog() fail", async () => {
    const form = new Window().onLoad(() => {
      throw new Error("no file");
    });
    expect(form.show(null, undefined, undefined, undefined, env)).rejects.toThrow("Load failed");
    await settle();
    expect(shown).toHaveLength(0);
    const dialog = new Window().onLoad(() => {
      return fixturePromise(() => {
        throw new Error("no file");
      });
    });
    expect(dialog.showDialog(null, null, env)).rejects.toThrow("Load failed");
    await settle();
    expect(shown).toHaveLength(0);
    expect(dialog.isDialog()).toBe(false);
  });

  test("show() loads first and honours startPosition; showDialog() is a sheet on its owner", async () => {
    const owner = new Window();
    const loads: string[] = [];
    const form = new Window().startPosition("center").onLoad(() => void loads.push("load"));
    await form.show(null, undefined, undefined, undefined, env);
    expect(loads).toEqual(["load"]);
    expect(shown[0].request).toMatchObject({ owner: null, sheet: false, center: true });
    const dialog = new Window();
    expect(dialog.isDialog()).toBe(false);
    const answer = dialog.showDialog({ name: "Ada" }, owner, env);
    await settle();
    expect(dialog.isDialog()).toBe(true);
    expect(shown[1].window).toBe(dialog);
    expect(shown[1].request).toMatchObject({ owner, sheet: true });
    expect(dialog.showDialog()).rejects.toThrow(/already loaded/);
    const dialogClose = dialog.close({ ok: true });
    expect(dialog.isDialog()).toBe(false);
    expect(await answer).toEqual({ ok: true });
    await dialogClose;
  });

  test("the close box closes it (Unload first); a dialog closed by its box answers null", async () => {
    let unloads = 0;
    const dialog = new Window().onUnload(() => unloads++);
    const answer = dialog.showDialog(null, null, env);
    await settle();
    shown[0].request.closeRequest?.();
    expect(unloads).toBe(1);
    expect(await answer).toBeNull();
  });

  test("a dialog closed by its own Load never shows", async () => {
    const dialog = new Window();
    dialog.onLoad(() => void dialog.close("early"));
    expect(await dialog.showDialog(null, null, env)).toBe("early");
    expect(shown).toHaveLength(0);
  });

  test("a window with no environment and no hosted owner has no window host", async () => {
    expect(() => new Window().show()).toThrow("no window host");
    expect(new Window().showDialog()).rejects.toThrow("no window host");
    const owner = new Window();
    env.mount(owner);
    const dialog = new Window();
    void dialog.showDialog(null, owner);
    await settle();
    expect(shown.map((s) => s.window)).toEqual([dialog]);
  });

  test("a dialog with no window to sheet onto is a modal on the desktop", async () => {
    const dialog = new Window();
    const answer = dialog.showDialog(null, null, env);
    await settle();
    expect(shown[0].request).toMatchObject({ owner: null, sheet: false, modal: true });
    const dialogClose = dialog.close();
    expect(await answer).toBeNull();
    await dialogClose;
  });

  test("close() takes a shown window off through its window host, and it is closed at once", async () => {
    const leaving: Window[] = [];
    const desk = recordingEnvironment(320, true, { host: null });
    attachHostServices(desk.environment, {
      windows: {
        present: (win) => void desk.environment.mount(win),
        close: (win) => void leaving.push(win),
      },
      widgetState: memoryWidgetState(),
    });
    let unloads = 0;
    const form = new Window().onUnload(() => unloads++);
    await form.show(null, undefined, undefined, undefined, desk.environment);
    const formClose = form.close();
    expect(unloads).toBe(1);
    expect(leaving).toEqual([form]);
    expect(form.lifecycle).toBe("mounted");
    expect(form.isClosed()).toBe(true);
    expect(form.isVisible()).toBe(false);
    expect(() => form.show(null, undefined, undefined, undefined, desk.environment)).toThrow(
      /was closed/,
    );
    expect(form.showDialog(null, null, desk.environment)).rejects.toThrow(/was closed/);
    form.dispose();
    const unshown = new Window();
    const unshownClose = unshown.close();
    expect(unshown.lifecycle).toBe("disposed");
    await formClose;
    await unshownClose;
  });

  test("a dialog whose window is disposed without close() answers null", async () => {
    const dialog = new Window();
    const answer = dialog.showDialog(null, null, env);
    await settle();
    dialog.dispose();
    expect(await answer).toBeNull();
  });

  test("a loaded window disposed without close() still runs its Unload, and its dialog answers null after it", async () => {
    const seen: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const dialog = new Window().onUnload(async () => {
      seen.push("unload begins");
      await gate;
      seen.push("unload ends");
    });
    const answer = dialog.showDialog(null, null, env);
    await settle();
    dialog.dispose();
    await settle();
    expect(seen).toEqual(["unload begins"]);
    expect([dialog.isClosed(), dialog.isLoaded()]).toEqual([true, true]);
    release();
    expect(await answer).toBeNull();
    expect(seen).toEqual(["unload begins", "unload ends"]);
    expect(dialog.isLoaded()).toBe(false);
  });

  test("presented() waits for a dialog's present, which follows its Load, and for its host", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let mounted!: () => void;
    const desk = recordingEnvironment(320, true, { host: null });
    attachHostServices(desk.environment, {
      windows: { present: () => new Promise<void>((resolve) => (mounted = resolve)) },
      widgetState: memoryWidgetState(),
    });
    const dialog = new Window().onLoad(async () => {
      await gate;
    });
    void dialog.showDialog(null, null, desk.environment);
    let done = false;
    const presented = windowSystem(dialog)
      .presented()
      .then(() => {
        done = true;
      });
    release();
    await settle();
    expect(done).toBe(false);
    mounted();
    await presented;
    expect(done).toBe(true);
    const unshown = new Window();
    const gone = windowSystem(unshown).presented();
    unshown.dispose();
    await gone;
  });

  const within = <T>(p: Promise<T>, ms = 500) =>
    Promise.race([
      p,
      new Promise<"hung">((resolve) =>
        setTimeout(() => {
          resolve("hung");
        }, ms),
      ),
    ]);

  test("load() or show() from inside the window's own Load answers at once instead of waiting for itself", async () => {
    const shows = new Window().title("shows");
    shows.onLoad(async () => {
      await shows.show(null, undefined, undefined, undefined, env);
    });
    expect(await within(shows.show(null, undefined, undefined, undefined, env))).toBe(shows);
    expect(shown.map((s) => s.window)).toEqual([shows]);
    const loads = new Window();
    loads.onLoad(async () => {
      await loads.load();
    });
    expect(await within(loads.load())).toBe(loads);
    expect(loads.isLoaded()).toBe(true);
  });

  for (const method of ["load", "show"] as const)
    test(`TypeScript ${method} after await joins Load; finishing the handler releases it`, async () => {
      const sandbox = createSandboxEnvironment();
      const sEnv = sandbox.environment;
      const sShown = sandbox.windows;
      const called = Promise.withResolvers<undefined>();
      const finish = Promise.withResolvers<undefined>();
      let inner: Promise<Window> | undefined;
      let answered = false;
      const form = new Window().onLoad(async () => {
        await Promise.resolve();
        inner =
          method === "load" ? form.load() : form.show(null, undefined, undefined, undefined, sEnv);
        void inner.then(() => {
          answered = true;
        });
        called.resolve(undefined);
        await finish.promise;
      });
      const outer = form.show(null, undefined, undefined, undefined, sEnv);
      try {
        await called.promise;
        expect(answered).toBe(false);
        expect(sShown).toHaveLength(0);
      } finally {
        finish.resolve();
        await outer;
      }
      expect(await inner).toBe(form);
      expect(answered).toBe(true);
      expect(sShown.map((s) => s.window)).toEqual([form]);
      await form.close();
      sEnv.dispose();
    });

  test("a Load that fails leaves the window closed: no Unload, nothing to show again", async () => {
    const seen: string[] = [];
    const form = new Window()
      .onLoad(() => {
        throw new Error("no file");
      })
      .onUnload(() => void seen.push("unload"));
    expect(form.showDialog(null, null, env)).rejects.toThrow("Load failed");
    await settle();
    expect([form.isLoaded(), form.isClosed(), form.isDialog()]).toEqual([false, true, false]);
    const formClose = form.close();
    expect(seen).toEqual([]);
    expect(() => form.show(null, undefined, undefined, undefined, env)).toThrow(/was closed/);
    expect(form.showDialog(null, null, env)).rejects.toThrow(/was closed/);
    expect(shown).toHaveLength(0);
    await formClose;
  });

  test("a show from outside the Load waits for it; only the Load's own calls answer at once", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const seen: string[] = [];
    const form = new Window().title("Waits").onLoad(async () => {
      seen.push("load begins");
      await gate;
      seen.push("load ends");
    });
    const loading = form.load();
    await settle();
    const other = form.show(null, undefined, undefined, undefined, env).then(() => {
      seen.push("shown");
    });
    await settle();
    expect(shown).toHaveLength(0);
    release();
    await Promise.all([loading, other]);
    expect(seen).toEqual(["load begins", "load ends", "shown"]);
    expect(shown.map((s) => s.window)).toEqual([form]);
  });

  test("a show inside its Load is the outer call's: hide, then show again, shows it again", async () => {
    const shows: string[] = [];
    const desk = recordingEnvironment(320, true, { host: null });
    attachHostServices(desk.environment, {
      windows: {
        present: (win) => {
          shows.push("present");
          desk.environment.mount(win);
        },
        show: () => void shows.push("show"),
        hide: () => void shows.push("hide"),
      },
      widgetState: memoryWidgetState(),
    });
    const form = new Window().title("Again");
    form.onLoad(() => void form.show(null, undefined, undefined, undefined, desk.environment));
    await form.load();
    form.hide();
    await form.show(null, undefined, undefined, undefined, desk.environment);
    expect(shows).toEqual(["present", "hide", "show"]);
  });

  test("a Load inside a dialog shows it once, as the dialog; a dialog inside a show's Load shows once", async () => {
    const dialog = new Window().title("Dialog");
    dialog.onLoad(() => void dialog.show(null, undefined, undefined, undefined, env));
    const answer = dialog.showDialog(null, null, env);
    await settle();
    expect(shown.map((s) => [s.window.getTitle(), s.request.modal === true])).toEqual([
      ["Dialog", true],
    ]);
    const dialogClose = dialog.close(7);
    expect(await answer).toBe(7);
    shown.length = 0;
    const shows = new Window().title("Shows");
    let inner: Promise<unknown> | null = null;
    const readInner = (): Promise<unknown> | null => inner;
    shows.onLoad(() => void (inner = shows.showDialog(null, null, env)));
    await shows.show(null, undefined, undefined, undefined, env);
    expect(shown).toHaveLength(1);
    const showsClose = shows.close(1);
    expect(await readInner()).toBe(1);
    await dialogClose;
    await showsClose;
  });

  test("fireUnload skips a presented window so closeRequest and close() own its Unload", async () => {
    const { windowSystem } = await import("./window.ts");
    const events: string[] = [];
    const win = new Window()
      .title("Presented")
      .onCloseRequest(() => {
        events.push("closeRequest");
        void win.close();
      })
      .onUnload(async () => {
        events.push("unload start");
        await settle();
        events.push("unload end");
      });
    await win.show(null, undefined, undefined, undefined, env);
    // Desktop windowClosing calls fireUnload() before the close action; it must
    // not preempt closeRequest() or fire Unload synchronously on presented windows.
    windowSystem(win).fireUnload();
    expect(events).toEqual([]);
    shown[0].request.closeRequest?.();
    await settle();
    await settle();
    expect(events).toEqual(["closeRequest", "unload start", "unload end"]);
    expect(win.isClosed()).toBe(true);
  });
});
