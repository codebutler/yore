import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  bindBluetoothHost,
  type BluetoothDevice,
  type BluetoothState,
} from "../../../sdk/platform/bluetooth.ts";
import { menuRows } from "../../../sdk/gui/internal/menu-tree.ts";
import { installAppRuntimeFixture } from "../../../sdk/system/apps/internal/app-service-test-fixture.ts";
import { iconById } from "../../../sdk/system/tray/internal/model.ts";
import { showBluetooth } from "./status-tray.ts";

installAppRuntimeFixture(beforeAll, afterAll);

const buds: BluetoothDevice = {
  id: "38:18:4C:AA:BB:CC",
  name: "Field Buds",
  kind: "headphones",
  paired: true,
  connected: true,
  signal: null,
  battery: 70,
  alsoTypes: false,
};

test("the Bluetooth menu has the devices the computer knows, while there is a radio", () => {
  let state: BluetoothState | null = null;
  let changed = () => {};
  const said: string[] = [];
  const unbind = bindBluetoothHost({
    read: () => state,
    subscribe(listener) {
      changed = listener;
      return () => {};
    },
    look: () => () => {},
    setOn: (on) => Promise.resolve(void said.push(`on ${String(on)}`)),
    connect: (id) => {
      said.push(`connect ${id}`);
      return new Promise(() => {});
    },
    disconnect: (id) => Promise.resolve(void said.push(`disconnect ${id}`)),
    forget: () => Promise.resolve(),
  });
  const ended = new AbortController();
  const tell = (next: BluetoothState | null) => {
    state = next;
    changed();
  };
  const icon = () => iconById("system-bluetooth");
  const spec = () => icon()?.spec.get();
  const rows = () => {
    const menu = spec()?.menu;
    return menu ? menuRows(menu) : [];
  };
  try {
    showBluetooth(ended.signal, () => said.push("chooser"));
    expect(icon()).toBeNull();
    const mouse = { ...buds, id: "m", name: "Mouse", kind: "mouse", connected: false } as const;
    const devices = [buds, { ...mouse, battery: null }, { ...mouse, id: "n", paired: false }];
    tell({ on: true, devices });
    expect(spec()).toMatchObject({ icon: "px-bluetooth", label: "Field Buds, 70%" });
    expect(rows().map((row) => ("label" in row ? row.label : ""))).toEqual([
      "Bluetooth",
      "",
      "Field Buds, 70%",
      "Mouse",
      "",
      "Chooser…",
    ]);
    for (const row of rows()) if ("action" in row) void row.action?.();
    expect(said).toEqual(["on false", `disconnect ${buds.id}`, "connect m", "chooser"]);
    tell({ on: false, devices });
    expect(spec()?.label).toBe("Bluetooth is off");
    expect(rows()).toHaveLength(3);
    tell(null);
    expect(icon()).toBeNull();
  } finally {
    ended.abort();
    unbind();
  }
});
