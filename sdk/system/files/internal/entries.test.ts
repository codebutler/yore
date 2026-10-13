import { describe, expect, test } from "bun:test";
import {
  appEntry,
  appEntries,
  formerAppPathRewrites,
} from "../../apps/internal/native-file-entries.ts";

const appearance = {
  id: "settings-display",
  label: "Appearance",
  kind: "app",
  category: "setting",
  icon: "px-monitor",
  formerLabels: ["Display"],
};

describe("appEntries formerLabels", () => {
  test("lists the current label and hides the old one as an alias", () => {
    const entries = appEntries(appearance);
    expect(entries.map((e) => e.name)).toEqual(["Appearance.app", "Display.app"]);
    expect(entries[0]).toMatchObject({
      type: "app",
      path: "/System/Settings/Appearance.app",
      appId: "settings-display",
    });
    expect(entries[1]).toMatchObject({
      type: "alias",
      path: "/System/Settings/Display.app",
      target: "/System/Settings/Appearance.app",
      hidden: true,
      appId: "settings-display",
    });
  });

  test("appEntry stays on the current label only", () => {
    expect(appEntry(appearance).path).toBe("/System/Settings/Appearance.app");
  });

  test("ignores a former label that matches the current one", () => {
    const entries = appEntries({ ...appearance, formerLabels: ["Appearance", "Display"] });
    expect(entries.filter((e) => e.type === "alias")).toHaveLength(1);
    expect(entries[1].name).toBe("Display.app");
  });

  test("path rewrites map old .app paths onto the current one", () => {
    expect(formerAppPathRewrites(appearance)).toEqual([
      {
        from: "/System/Settings/Display.app",
        to: "/System/Settings/Appearance.app",
        oldFile: "Display.app",
        newFile: "Appearance.app",
      },
    ]);
  });
});
