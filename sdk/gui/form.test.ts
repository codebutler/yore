// Form's lifecycle headless: load once, a dialog's answer, the close box.

import { fixturePromise } from "../std/testing/promise.ts";
import { required as requiredFixtureValue } from "../std/testing/required.ts";
import { afterEach, expect, test } from "bun:test";
import { Form } from "./form.ts";
import { createSandboxEnvironment } from "./internal/sandbox-environment.ts";
import type { WidgetEvent, WidgetId } from "../platform/renderer/types.ts";
import { Box } from "./internal/widgets/box.ts";
import { Button } from "./internal/widgets/button.ts";
import { Text } from "./internal/widgets/text.ts";
import { windowsKeptOpen } from "./internal/window-presenter.ts";
import { recordingEnvironment } from "./test-environment.ts";
import { attachHostServices, memoryWidgetState } from "./internal/host-services.ts";
import { windowSystem } from "./internal/window-system.ts";

// Every form here is shown on this environment's recorded window host.
const host = recordingEnvironment();
const env = host.environment;
const shown = host.windows.presented;
afterEach(() => void (shown.length = 0));

const bounds = { left: 10, top: 20, right: 210, bottom: 140, width: 200, height: 120 };
const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
function pointer(id: WidgetId, phase: "down" | "move" | "up"): WidgetEvent {
  return {
    type: "pointer",
    id,
    phase,
    pointerId: 1,
    pointerType: "mouse",
    primary: true,
    button: 0,
    buttons: phase === "up" ? 0 : 1,
    clientX: 35,
    clientY: 55,
    movementX: 0,
    movementY: 0,
    pressure: 0.5,
    bounds,
    modifiers,
  };
}
function press(id: WidgetId): WidgetEvent {
  return {
    type: "press",
    id,
    button: 0,
    clientX: 35,
    clientY: 55,
    clickCount: 1,
    pointerType: "mouse",
    bounds,
    modifiers,
  };
}

test("a form surface counts only its own pointer and press events", () => {
  const local = recordingEnvironment();
  const button = new Button("button");
  const label = new Text("label");
  const surface = new Box().children([button, label]);
  const form = new Form().child(surface).formSurface(surface);
  const seen: string[] = [];
  form.onMouseDown((e) => seen.push(`down ${String(e.x)},${String(e.y)}`));
  form.onMouseMove((e) => seen.push(`move ${String(e.x)},${String(e.y)}`));
  form.onMouseUp((e) => seen.push(`up ${String(e.x)},${String(e.y)}`));
  form.onClick((e) => seen.push(`click ${String(e.x)},${String(e.y)}`));
  local.environment.mount(form);
  const tree = requiredFixtureValue(
    local.renderer.mounts.at(-1),
    "a form surface counts only its own pointer and press events requires local.renderer.mounts.at(-1)",
  );

  for (const child of [button, label]) {
    local.renderer.emit(pointer(child.id, "down"), tree);
    local.renderer.emit(pointer(child.id, "move"), tree);
    local.renderer.emit(pointer(child.id, "up"), tree);
    local.renderer.emit(press(child.id), tree);
  }
  expect(seen).toEqual([]);

  tree.inputs.pointerDown({
    press: 1,
    clientX: 35,
    clientY: 55,
    targetWidgets: [surface.id, form.id],
  });
  local.renderer.emit(pointer(surface.id, "down"), tree);
  local.renderer.emit(pointer(surface.id, "move"), tree);
  local.renderer.emit(pointer(surface.id, "up"), tree);
  expect(seen).toEqual(["down 25,35", "move 25,35", "up 25,35"]);
  local.environment.dispose();
});

test("a form surface counts a press armed on that surface", () => {
  const local = recordingEnvironment();
  // A Button surface lets RecordingRenderer deliver a programmatic press;
  // ordinary form surfaces get the same press after their physical stream.
  const surface = new Button("surface");
  const form = new Form().child(surface).formSurface(surface);
  const seen: string[] = [];
  form.onClick((e) => seen.push(`${String(e.x)},${String(e.y)}`));
  local.environment.mount(form);
  const tree = requiredFixtureValue(
    local.renderer.mounts.at(-1),
    "a form surface counts a press armed on that surface requires local.renderer.mounts.at(-1)",
  );
  local.renderer.emit(pointer(surface.id, "down"), tree);
  local.renderer.emit(press(surface.id), tree);
  expect(seen).toEqual(["25,35"]);
  local.environment.dispose();
});

test("a form surface emits no Mouse events while its window is dragging", () => {
  const local = recordingEnvironment();
  const source = new Text("drag").draggable(true);
  const surface = new Box().child(source);
  const form = new Form().child(surface).formSurface(surface);
  const moves: number[] = [];
  form.onMouseMove(() => moves.push(1));
  local.environment.mount(form);
  const tree = requiredFixtureValue(
    local.renderer.mounts.at(-1),
    "a form surface emits no Mouse events while its window is dragging requires local.renderer.mounts.at(-1)",
  );

  local.renderer.emit(pointer(source.id, "down"), tree);
  local.renderer.emit(
    {
      ...pointer(source.id, "move"),
      clientX: 80,
      movementX: 45,
    },
    tree,
  );
  local.renderer.emit(pointer(surface.id, "move"), tree);
  expect(moves).toEqual([]);
  local.renderer.emit(pointer(source.id, "up"), tree);
  local.renderer.emit(pointer(surface.id, "move"), tree);
  expect(moves).toEqual([1]);
  local.environment.dispose();
});

/** Lets a pending load or show run its next steps. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test("a code-built form keeps its program alive and closes when that lifetime ends", async () => {
  const lifetime = new AbortController();
  const form = await new Form().show(null, lifetime.signal, undefined, undefined, env);
  expect(windowsKeptOpen(lifetime.signal)).toBe(1);
  const formClose = form.close();
  expect(windowsKeptOpen(lifetime.signal)).toBe(0);
  const next = await new Form().show(null, lifetime.signal, undefined, undefined, env);
  expect(windowsKeptOpen(lifetime.signal)).toBe(1);
  lifetime.abort();
  expect(windowsKeptOpen(lifetime.signal)).toBe(0);
  expect(next.show(null, undefined, undefined, undefined, env)).rejects.toThrow("closed");
  expect(new Form().show(null, lifetime.signal, undefined, undefined, env)).rejects.toThrow(
    "has ended",
  );

  await formClose;
});

test("Load runs once, with its argument; close runs Unload and ends the form", async () => {
  const seen: string[] = [];
  const form = new Form()
    .onLoad((arg) => void seen.push(`load ${JSON.stringify(arg)}`))
    .onUnload(() => seen.push("unload"));
  // Not shown yet: nothing to read from a frame, not closed, not showing.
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
  // Done: it loads no more.
  await form.load();
  expect(form.isLoaded()).toBe(false);

  await formClose;
  await formCloseAgain;
});

test("close() waits for an async Unload handler, and a failing one still closes the form", async () => {
  const seen: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const form = new Form()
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
  // Closed from close() on, while its Unload still runs: it shows no more.
  expect([form.isClosed(), form.isLoaded()]).toEqual([true, true]);
  expect(form.show(null, undefined, undefined, undefined, env)).rejects.toThrow(
    "the form was closed",
  );
  await Promise.resolve();
  // A second close waits for the one under way.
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
  const form = new Form()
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
  // A window host that takes a moment to put the window up.
  let mounted!: () => void;
  const desk = recordingEnvironment(320, true, { host: null });
  const presented: Form[] = [];
  attachHostServices(desk.environment, {
    windows: {
      present: (win) => {
        presented.push(win as Form);
        return new Promise<void>((resolve) => (mounted = resolve));
      },
    },
    widgetState: memoryWidgetState(),
  });
  const form = new Form().onLoad(async () => {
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

test("a Load that fails leaves the form unshown, and show() and showDialog() fail", async () => {
  const form = new Form().onLoad(() => {
    throw new Error("no file");
  });
  expect(form.show(null, undefined, undefined, undefined, env)).rejects.toThrow("Load failed");
  await settle();
  expect(shown).toHaveLength(0);
  const dialog = new Form().onLoad(() => {
    return fixturePromise(() => {
      throw new Error("no file");
    });
  });
  expect(dialog.showDialog(null, null, env)).rejects.toThrow("Load failed");
  await settle();
  expect(shown).toHaveLength(0);
  expect(dialog.isDialog()).toBe(false);
});

test("show() loads first and centres it; showDialog() is a sheet on its owner", async () => {
  const owner = new Form();
  const loads: string[] = [];
  const form = new Form().onLoad(() => void loads.push("load"));
  await form.show(null, undefined, undefined, undefined, env);
  expect(loads).toEqual(["load"]);
  expect(shown[0].request).toMatchObject({ owner: null, sheet: false, center: true });
  const dialog = new Form();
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
  const dialog = new Form().onUnload(() => unloads++);
  const answer = dialog.showDialog(null, null, env);
  await settle();
  shown[0].request.closeRequest?.();
  expect(unloads).toBe(1);
  expect(await answer).toBeNull();
});

test("a dialog closed by its own Load never shows", async () => {
  const dialog = new Form();
  dialog.onLoad(() => void dialog.close("early"));
  expect(await dialog.showDialog(null, null, env)).toBe("early");
  expect(shown).toHaveLength(0);
});

test("a form with no environment and no hosted owner has no window host", async () => {
  expect(new Form().show()).rejects.toThrow("no window host");
  expect(new Form().showDialog()).rejects.toThrow("no window host");
  // Shown on its owner's host when it has no environment of its own.
  const owner = new Form();
  env.mount(owner);
  const dialog = new Form();
  void dialog.showDialog(null, owner);
  await settle();
  expect(shown.map((s) => s.window)).toEqual([dialog]);
});

test("a dialog with no window to sheet onto is a modal on the desktop", async () => {
  const dialog = new Form();
  const answer = dialog.showDialog(null, null, env);
  await settle();
  expect(shown[0].request).toMatchObject({ owner: null, sheet: false, modal: true });
  const dialogClose = dialog.close();
  expect(await answer).toBeNull();

  await dialogClose;
});

test("close() takes a shown form off through its window host, and it is closed at once", async () => {
  // A host that mounts what it shows and animates what it closes: it
  // disposes the window only when its departure has run.
  const leaving: Form[] = [];
  const desk = recordingEnvironment(320, true, { host: null });
  attachHostServices(desk.environment, {
    windows: {
      present: (win) => void desk.environment.mount(win),
      close: (win) => void leaving.push(win as Form),
    },
    widgetState: memoryWidgetState(),
  });
  let unloads = 0;
  const form = new Form().onUnload(() => unloads++);
  await form.show(null, undefined, undefined, undefined, desk.environment);
  const formClose = form.close();
  expect(unloads).toBe(1);
  expect(leaving).toEqual([form]);
  // Still on the desktop while it leaves, but closed from the program's side.
  expect(form.lifecycle).toBe("mounted");
  expect(form.isClosed()).toBe(true);
  expect(form.isVisible()).toBe(false);
  // Closed is closed: it does not come back while it is still leaving.
  expect(form.show(null, undefined, undefined, undefined, desk.environment)).rejects.toThrow(
    /was closed/,
  );
  expect(form.showDialog(null, null, desk.environment)).rejects.toThrow(/was closed/);
  form.dispose();
  // A form never put on a desktop is disposed at once.
  const unshown = new Form();
  const unshownClose = unshown.close();
  expect(unshown.lifecycle).toBe("disposed");

  await formClose;
  await unshownClose;
});

test("a dialog whose window is disposed without close() answers null", async () => {
  const dialog = new Form();
  const answer = dialog.showDialog(null, null, env);
  await settle();
  dialog.dispose();
  expect(await answer).toBeNull();
});

test("a loaded form disposed without close() still runs its Unload, and its dialog answers null after it", async () => {
  const seen: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const dialog = new Form().onUnload(async () => {
    seen.push("unload begins");
    await gate;
    seen.push("unload ends");
  });
  const answer = dialog.showDialog(null, null, env);
  await settle();
  // Its owner went, taking its sheet with it.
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
  const dialog = new Form().onLoad(async () => {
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
  // A form that goes without being shown: nothing to wait for.
  const unshown = new Form();
  const gone = windowSystem(unshown).presented();
  unshown.dispose();
  await gone;
});

/** A promise, or "hung" when it has not settled in time (a re-entrant load
 *  once waited for itself for ever). */
const within = <T>(p: Promise<T>, ms = 500) =>
  Promise.race([
    p,
    new Promise<"hung">((resolve) =>
      setTimeout(() => {
        resolve("hung");
      }, ms),
    ),
  ]);

test("load() or show() from inside the form's own Load answers at once instead of waiting for itself", async () => {
  const shows = new Form().title("shows");
  shows.onLoad(async () => {
    await shows.show(null, undefined, undefined, undefined, env);
  });
  expect(await within(shows.show(null, undefined, undefined, undefined, env))).toBe(shows);
  expect(shown.map((s) => s.window)).toEqual([shows]);
  const loads = new Form();
  loads.onLoad(async () => {
    await loads.load();
  });
  expect(await within(loads.load())).toBe(loads);
  expect(loads.isLoaded()).toBe(true);
});

// JavaScript has no implicit async Load context. After the first await,
// calls join the pending Load like an outside caller. Await them only once
// the handler has returned; waiting inside it creates a cycle.
for (const method of ["load", "show"] as const)
  test(`TypeScript ${method} after await joins Load; finishing the handler releases it`, async () => {
    const sandbox = createSandboxEnvironment();
    const env = sandbox.environment;
    const shown = sandbox.windows;
    const called = Promise.withResolvers<undefined>();
    const finish = Promise.withResolvers<undefined>();
    let inner: Promise<Form> | undefined;
    let answered = false;
    const form = new Form().onLoad(async () => {
      await Promise.resolve();
      inner =
        method === "load" ? form.load() : form.show(null, undefined, undefined, undefined, env);
      void inner.then(() => {
        answered = true;
      });
      called.resolve(undefined);
      await finish.promise;
    });
    const outer = form.show(null, undefined, undefined, undefined, env);
    try {
      await called.promise;
      // This continuation runs after an immediately resolved inner call's
      // .then would run. No timer or sleep is needed to distinguish it.
      expect(answered).toBe(false);
      expect(shown).toHaveLength(0);
    } finally {
      finish.resolve();
      await outer;
    }
    expect(await inner).toBe(form);
    expect(answered).toBe(true);
    expect(shown.map((s) => s.window)).toEqual([form]);
    await form.close();
    env.dispose();
  });

test("a Load that fails leaves the form closed: no Unload, nothing to show again", async () => {
  const seen: string[] = [];
  const form = new Form()
    .onLoad(() => {
      throw new Error("no file");
    })
    .onUnload(() => void seen.push("unload"));
  expect(form.showDialog(null, null, env)).rejects.toThrow("Load failed");
  await settle();
  expect([form.isLoaded(), form.isClosed(), form.isDialog()]).toEqual([false, true, false]);
  const formClose = form.close();
  expect(seen).toEqual([]);
  expect(form.show(null, undefined, undefined, undefined, env)).rejects.toThrow(/was closed/);
  expect(form.showDialog(null, null, env)).rejects.toThrow(/was closed/);
  expect(shown).toHaveLength(0);

  await formClose;
});

test("a show from outside the Load waits for it; only the Load's own calls answer at once", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const seen: string[] = [];
  const form = new Form().title("Waits").onLoad(async () => {
    seen.push("load begins");
    await gate;
    seen.push("load ends");
  });
  const loading = form.load();
  await settle();
  // Another caller while the Load waits: it waits too.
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
  const form = new Form().title("Again");
  form.onLoad(() => void form.show(null, undefined, undefined, undefined, desk.environment));
  await form.load();
  form.hide();
  await form.show(null, undefined, undefined, undefined, desk.environment);
  expect(shows).toEqual(["present", "hide", "show"]);
});

test("a Load inside a dialog shows it once, as the dialog; a dialog inside a show's Load shows once", async () => {
  const dialog = new Form().title("Dialog");
  dialog.onLoad(() => void dialog.show(null, undefined, undefined, undefined, env));
  const answer = dialog.showDialog(null, null, env);
  await settle();
  expect(shown.map((s) => [s.window.getTitle(), s.request.modal === true])).toEqual([
    ["Dialog", true],
  ]);
  const dialogClose = dialog.close(7);
  expect(await answer).toBe(7);
  shown.length = 0;
  const shows = new Form().title("Shows");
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
