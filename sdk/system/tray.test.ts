import { required as requireFixture } from "../std/testing/required.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { add, flashActivity, has, onClick, remove, setPixels, update } from "./tray.ts";
import { trayIcons } from "./tray/internal/model.ts";
import { makeProgram } from "./program/internal/program.ts";
import { programTrayIconCount } from "./tray/internal/program-icons.ts";

import { installAppRuntimeFixture } from "./apps/internal/app-service-test-fixture.ts";
installAppRuntimeFixture(beforeAll, afterAll);

test("the tray model keeps one icon per id, in insertion order", () => {
  try {
    add({ id: "model-a", label: "A" });
    add({ id: "model-b", label: "B" });
    const [a, b] = trayIcons.get();
    expect(a?.id).toBe("model-a");
    expect(b?.id).toBe("model-b");
    expect(has("model-a")).toBe(true);

    // Re-adding and updating change the spec in place: the icon keeps its
    // identity, so the taskbar keeps its row.
    add({ id: "model-a", label: "A2" });
    update("model-a", { attention: true });
    expect(trayIcons.get()[0]).toBe(a);
    expect(a.spec.get()).toEqual({ id: "model-a", label: "A2", attention: true });

    flashActivity("model-b");
    flashActivity("model-b");
    expect(b.activity.get()).toBe(2);

    remove("model-a");
    expect(has("model-a")).toBe(false);
    expect(trayIcons.get().map((icon) => icon.id)).toEqual(["model-b"]);

    // Missing ids are ignored.
    update("model-missing", { label: "x" });
    flashActivity("model-missing");
    remove("model-missing");
  } finally {
    remove("model-a");
    remove("model-b");
  }
});

test("add requires an id", () => {
  expect(() => {
    add({ id: "" });
  }).toThrow("tray.add: id required");
});

test("a program's icons are named under its app and go when it ends", () => {
  const life = new AbortController();
  const program = makeProgram({ title: "Notes", path: "", app: "droplet:Notes", end() {} });
  const opts = { program, signal: life.signal };
  try {
    add({ id: "main", label: "Notes" }, opts);
    expect(has("main", opts)).toBe(true);
    // Another program's "main" is another icon.
    expect(has("main")).toBe(false);
    const icon = requireFixture(
      trayIcons.get().find((i) => i.id === "droplet:Notes:main"),
      'tray.test.ts:57: expected trayIcons.get().find((i) => i.id === "droplet:Notes:main")',
    );
    const clicks: number[] = [];
    onClick("main", (e) => clicks.push(e.clickCount), opts);
    icon.handlers.get().click?.({ clickCount: 2 } as never);
    expect(clicks).toEqual([2]);
    setPixels("main", 1, 1, new Uint8Array([1, 2, 3, 4]), opts);
    expect(icon.spec.get().pixels?.data).toEqual(new Uint8ClampedArray([1, 2, 3, 4]));
    setPixels("main", 0, 0, new Uint8Array(), opts);
    expect(icon.spec.get().pixels).toBeNull();
    life.abort();
    expect(has("main", { program })).toBe(false);
  } finally {
    life.abort();
  }
});

test("two programs of one app each count only their own icons", () => {
  // Every run in the Wrench IDE is the wrench app's: their icons share its
  // record, and only a program's own may keep its forms in the tray.
  const one = makeProgram({ title: "One", path: "", app: "probe", end() {} });
  const two = makeProgram({ title: "Two", path: "", app: "probe", end() {} });
  const life = new AbortController();
  try {
    add({ id: "own-a" }, { program: one, signal: life.signal });
    expect(programTrayIconCount(one)).toBe(1);
    expect(programTrayIconCount(two)).toBe(0);
    add({ id: "own-b" }, { program: two });
    remove("own-b", { program: two });
    expect(programTrayIconCount(two)).toBe(0);
    // The icon goes with the program's lifetime.
    life.abort();
    expect(programTrayIconCount(one)).toBe(0);
  } finally {
    remove("own-a", { program: one });
    remove("own-b", { program: two });
  }
});
