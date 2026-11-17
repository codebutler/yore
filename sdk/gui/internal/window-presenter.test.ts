// The windows a lifetime keeps open: a window shown with a signal closes when
// the signal aborts, and its owner can count and watch them.

import { expect, test } from "bun:test";
import { Window } from "./widgets/window.ts";
import { onKeptWindowClosed, windowsKeptOpen } from "./window-presenter.ts";
import { recordingEnvironment } from "../test-environment.ts";

const env = recordingEnvironment().environment;

test("a window shown with a lifetime is counted until it closes", () => {
  const life = new AbortController();
  const closed: string[] = [];
  onKeptWindowClosed(life.signal, () => closed.push("closed"));
  const a = new Window().title("A");
  const b = new Window().title("B");
  void a.show(null, life.signal, undefined, undefined, env);
  void b.show(null, life.signal, undefined, undefined, env);
  void new Window().title("Not kept").show(null, undefined, undefined, undefined, env);
  expect(windowsKeptOpen(life.signal)).toBe(2);
  // The user closes one: its owner hears it.
  a.dispose();
  expect(windowsKeptOpen(life.signal)).toBe(1);
  expect(closed).toEqual(["closed"]);
  // The lifetime ends: the rest close with it.
  life.abort();
  expect(b.isClosed()).toBe(true);
  expect(windowsKeptOpen(life.signal)).toBe(0);
  expect(closed).toEqual(["closed", "closed"]);
});

test("a lifetime that has already ended shows nothing", () => {
  const life = new AbortController();
  life.abort();
  expect(() => new Window().show(null, life.signal, undefined, undefined, env)).toThrow(/ended/);
});

// The windows opening in an environment: shown, not mounted yet.
import { attachHostServices } from "./host-services.ts";
import { windowsOpeningIn } from "./window-presenter.ts";

/** An environment whose window host keeps each window it is shown, to be
 *  mounted (or failed) by the test. */
function deferredHost(answer: (() => void) | (() => Promise<unknown>) = () => {}) {
  const made = recordingEnvironment(320, true, { host: null });
  attachHostServices(made.environment, { windows: { present: () => answer() } });
  return made;
}

test("a window is opening from its show until it mounts", () => {
  const { environment, scheduler } = deferredHost();
  const win = new Window().title("W");
  void win.show(null, undefined, undefined, undefined, environment);
  expect(windowsOpeningIn(environment)).toEqual([win]);
  environment.mount(win);
  scheduler.flush();
  expect(windowsOpeningIn(environment)).toEqual([]);
});

test("a window shown and then closed before it mounts leaves no entry", () => {
  const { environment } = deferredHost();
  const win = new Window().title("W");
  void win.show(null, undefined, undefined, undefined, environment);
  win.dispose();
  expect(windowsOpeningIn(environment)).toEqual([]);
});

test("a window whose host fails to show it leaves no entry", async () => {
  const thrown = deferredHost(() => {
    throw new Error("no room");
  }).environment;
  expect(() => new Window().show(null, undefined, undefined, undefined, thrown)).toThrow("no room");
  expect(windowsOpeningIn(thrown)).toEqual([]);
  // The desktop's host mounts later; its answer settles when it has (or failed).
  let fail!: () => void;
  const later = deferredHost(() => new Promise<void>((resolve) => (fail = resolve))).environment;
  void new Window().show(null, undefined, undefined, undefined, later);
  expect(windowsOpeningIn(later)).toHaveLength(1);
  fail();
  await Promise.resolve();
  await Promise.resolve();
  expect(windowsOpeningIn(later)).toEqual([]);
});
