// Form's lifecycle headless: load once, a dialog's answer, the close box.

import { afterEach, expect, test } from "bun:test";
import { Form } from "./form.ts";
import {
  setWindowPresenter,
  windowsKeptOpen,
  type WindowShowRequest,
} from "./internal/window-presenter.ts";
import type { Window } from "./internal/widgets/window.ts";

const shown: [Window, WindowShowRequest][] = [];
setWindowPresenter({ present: (win, request) => void shown.push([win, request]) });
afterEach(() => void (shown.length = 0));

test("a code-built form keeps its program alive and closes when that lifetime ends", () => {
  const lifetime = new AbortController();
  const form = new Form().show(null, lifetime.signal);
  expect(windowsKeptOpen(lifetime.signal)).toBe(1);
  form.close();
  expect(windowsKeptOpen(lifetime.signal)).toBe(0);
  const next = new Form().show(null, lifetime.signal);
  expect(windowsKeptOpen(lifetime.signal)).toBe(1);
  lifetime.abort();
  expect(windowsKeptOpen(lifetime.signal)).toBe(0);
  expect(() => next.show()).toThrow("closed");
  expect(() => new Form().show(null, lifetime.signal)).toThrow("has ended");
});

test("Load runs once, with its argument; close runs Unload and ends the form", () => {
  const seen: string[] = [];
  const form = new Form()
    .onLoad((arg) => seen.push(`load ${JSON.stringify(arg)}`))
    .onUnload(() => seen.push("unload"));
  // Not shown yet: nothing to read from a frame, and not closed.
  expect([form.isClosed(), form.isActive(), form.isMinimized()]).toEqual([false, false, false]);
  form.load(3).load(4);
  expect(form.isLoaded()).toBe(true);
  form.close();
  expect(form.isClosed()).toBe(true);
  form.close();
  expect(seen).toEqual(["load 3", "unload"]);
  expect(form.isLoaded()).toBe(false);
  // Done: it loads no more.
  form.load();
  expect(form.isLoaded()).toBe(false);
});

test("show() loads first and centres it; showDialog() is a sheet on its owner", async () => {
  const owner = new Form();
  const loads: string[] = [];
  const form = new Form().onLoad(() => loads.push("load"));
  form.show();
  expect(loads).toEqual(["load"]);
  expect(shown[0]![1]).toMatchObject({ owner: null, sheet: false, center: true });
  const dialog = new Form();
  const answer = dialog.showDialog({ name: "Ada" }, owner);
  expect(shown[1]![0]).toBe(dialog);
  expect(shown[1]![1]).toMatchObject({ owner, sheet: true });
  expect(() => dialog.showDialog()).toThrow(/already loaded/);
  dialog.close({ ok: true });
  expect(await answer).toEqual({ ok: true });
});

test("the close box closes it (Unload first); a dialog closed by its box answers null", async () => {
  let unloads = 0;
  const dialog = new Form().onUnload(() => unloads++);
  const answer = dialog.showDialog();
  shown[0]![1].closeRequest?.();
  expect(unloads).toBe(1);
  expect(await answer).toBeNull();
});

test("a dialog closed by its own Load never shows", async () => {
  const dialog = new Form();
  dialog.onLoad(() => dialog.close("early"));
  expect(await dialog.showDialog()).toBe("early");
  expect(shown).toHaveLength(0);
});
