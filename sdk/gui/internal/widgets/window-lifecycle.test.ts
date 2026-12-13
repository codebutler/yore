// Window lifecycle tests: Load, Unload, show, showDialog, hide, close,
// startPosition, and §2.5 lifetime-end (no answer, no Unload).

import { afterEach, describe, expect, test } from "bun:test";
import { recordingEnvironment } from "../../test-environment.ts";
import { attachHostServices, memoryWidgetState } from "../host-services.ts";
import { windowsKeptOpen } from "../window-presenter.ts";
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
});
