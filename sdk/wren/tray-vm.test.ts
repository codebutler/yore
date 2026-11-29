import { required as requireFixture } from "../std/testing/required.ts";
// Tray from a Wren program: its icons are named under its app, carry a
// menu, answer clicks through a block, and leave with the program.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { installAppRuntimeFixture } from "../system/apps/internal/app-service-test-fixture.ts";
import { createTestVM, tick } from "./test-vm.ts";
import { makeProgram } from "../system/program/internal/program.ts";
import { trayIcons } from "../system/tray/internal/model.ts";
import { menuRows } from "../gui/internal/menu-tree.ts";
installAppRuntimeFixture(beforeAll, afterAll);

test("a program's tray icon: its menu, its click block, gone with the program", async () => {
  const program = makeProgram({ title: "Notes", path: "", app: "droplet:Notes", end() {} });
  const life = new AbortController();
  const vm = await createTestVM({
    stdlib: true,
    hosts: { caller: () => ({ window: null, signal: life.signal, program }) },
  });
  expect(
    await vm.interpret(`import "system/tray" for Tray
import "gui/toolkit" for Menu
var menu = Menu.new().add(Menu.new("New Note")).add(Menu.new("Quit"))
Tray.add({"id": "main", "icon": "px-note", "label": "Notes", "menu": menu})
Tray.onClick("main") {|e| System.print("click %(e.clickCount)") }
System.print(Tray.has("main"))`),
  ).toBe(0);
  const icon = trayIcons.get().find((i) => i.id === "droplet:Notes:main");
  expect(icon?.spec.get().label).toBe("Notes");
  expect(
    menuRows(
      requireFixture(
        requireFixture(icon, "tray-vm.test.ts:29: expected icon").spec.get().menu,
        "tray-vm.test.ts:29: expected icon!.spec.get().menu",
      ),
    ).map((r) => ("label" in r ? r.label : "")),
  ).toEqual(["New Note", "Quit"]);
  const box = { left: 0, top: 0, right: 16, bottom: 16, width: 16, height: 16 };
  requireFixture(icon, "tray-vm.test.ts:34: expected icon")
    .handlers.get()
    .click?.({
      ...box,
      source: 1 as never,
      x: 8,
      y: 8,
      button: 0,
      clickCount: 2,
      pointerType: "mouse",
      bounds: box,
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
    });
  await tick();
  expect(vm.output()).toBe("true\nclick 2\n");
  life.abort();
  expect(trayIcons.get().some((i) => i.id === "droplet:Notes:main")).toBe(false);
  await vm.dispose();
});
