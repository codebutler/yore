import { describe, expect, test } from "bun:test";
import { staticFs } from "./static-fs.ts";

function makeFs() {
  return staticFs({
    mountPath: "/Apps",
    subtree: {
      "/": () => [],
      "/Empty": () => [],
      "/Full": () => [{ type: "app", name: "X.app", path: "/Apps/Full/X.app" }],
    },
    xattrs: {
      "/Empty": { icon: "px-script", hideIfEmpty: true },
      "/Full": { icon: "px-script", hideIfEmpty: true },
    },
  });
}

describe("staticFs hideIfEmpty", () => {
  test("omits an empty hideIfEmpty folder from its parent listing", async () => {
    const names = (await makeFs().list("/")).map((e) => e.name);
    expect(names).not.toContain("Empty");
    expect(names).toContain("Full");
  });

  test("shows the folder again once its subtree has entries", async () => {
    const entries: { type: "app"; name: string; path: string }[] = [];
    const fs = staticFs({
      mountPath: "/Apps",
      subtree: { "/": () => [], "/Empty": () => entries },
      xattrs: { "/Empty": { hideIfEmpty: true } },
    });
    expect((await fs.list("/")).map((e) => e.name)).not.toContain("Empty");
    entries.push({ type: "app", name: "X.app", path: "/Apps/Empty/X.app" });
    expect((await fs.list("/")).map((e) => e.name)).toContain("Empty");
  });

  test("direct stat still resolves a hidden folder", async () => {
    const entry = await makeFs().stat("/Empty");
    expect(entry).toMatchObject({ type: "folder", name: "Empty" });
  });

  test("hideIfEmpty never leaks onto folder entries", async () => {
    const fs = makeFs();
    const full = (await fs.list("/")).find((e) => e.name === "Full");
    expect(full.hideIfEmpty).toBeUndefined();
    expect((await fs.stat("/Full")).hideIfEmpty).toBeUndefined();
  });

  test("folders without the flag list even when empty", async () => {
    const fs = staticFs({
      mountPath: "/Apps",
      subtree: { "/": () => [], "/Plain": () => [] },
    });
    expect((await fs.list("/")).map((e) => e.name)).toContain("Plain");
  });
});

describe("staticFs hidden leaves", () => {
  function makeFs() {
    return staticFs({
      mountPath: "/System",
      subtree: {
        "/Settings": () => [
          { type: "app", name: "Appearance.app", path: "/System/Settings/Appearance.app" },
          {
            type: "alias",
            name: "Display.app",
            path: "/System/Settings/Display.app",
            target: "/System/Settings/Appearance.app",
            hidden: true,
          },
        ],
      },
    });
  }

  test("omits hidden leaves from list", async () => {
    const names = (await makeFs().list("/Settings")).map((e) => e.name);
    expect(names).toContain("Appearance.app");
    expect(names).not.toContain("Display.app");
  });

  test("stat still resolves a hidden leaf", async () => {
    const entry = await makeFs().stat("/Settings/Display.app");
    expect(entry).toMatchObject({
      type: "alias",
      name: "Display.app",
      target: "/System/Settings/Appearance.app",
    });
  });
});
