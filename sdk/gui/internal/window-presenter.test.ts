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
  const a = new Window().title("A").show(null, life.signal, undefined, undefined, env);
  const b = new Window().title("B").show(null, life.signal, undefined, undefined, env);
  new Window().title("Not kept").show(null, undefined, undefined, undefined, env);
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
