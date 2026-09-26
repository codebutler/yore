import { expect, test } from "bun:test";
import { add, flashActivity, has, remove, trayIcons, update } from "./tray.ts";

import "./apps/internal/app-service-test-fixture.ts";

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
    expect(trayIcons.get()[0]).toBe(a!);
    expect(a!.spec.get()).toEqual({ id: "model-a", label: "A2", attention: true });

    flashActivity("model-b");
    flashActivity("model-b");
    expect(b!.activity.get()).toBe(2);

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
  expect(() => add({ id: "" })).toThrow("tray.add: id required");
});
