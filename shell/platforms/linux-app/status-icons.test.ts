import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { sessionBusAddress } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { installAppRuntimeFixture } from "../../../sdk/system/apps/internal/app-service-test-fixture.ts";
import { iconById, putIcon, removeIcon } from "../../../sdk/system/tray/internal/model.ts";
import { showStatusIcons } from "./status-icons.ts";

installAppRuntimeFixture(beforeAll, afterAll);

test("an app that was started outside a login session goes on when it adds a tray icon", async () => {
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  // What the app's root shows its icons with, where there is no session.
  const hide = showStatusIcons(() => sessionBusAddress({}), "Demo");
  try {
    const mine = putIcon({ id: "demo", label: "Demo", icon: "px-heart" });
    expect(iconById("demo")).toBe(mine);
    for (let turn = 0; turn < 50 && !warned.mock.calls.length; turn++) await Promise.resolve();
    expect(warned.mock.calls).toEqual([
      ["[tray] demo is not shown:", "Error: There is no session bus here"],
    ]);
    removeIcon("demo");
    expect(iconById("demo")).toBeNull();
  } finally {
    hide();
    removeIcon("demo");
    warned.mockRestore();
  }
});
