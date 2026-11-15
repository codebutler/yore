import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, test, expect } from "bun:test";
import {
  formatBytes,
  formatAge,
  flattenVisible,
  ancestorPaths,
  findNode,
  layoutSunburst,
  sunburstGeom,
  arcAtPoint,
  type UsageNode,
} from "./usage-model.ts";

function file(path: string, size: number): UsageNode {
  return {
    path,
    name: path.split("/").pop() ?? path,
    isFolder: false,
    size,
    items: 0,
    modifiedAt: null,
    children: [],
  };
}
function folder(path: string, children: UsageNode[]): UsageNode {
  const sorted = [...children].sort((a, b) => b.size - a.size);
  return {
    path,
    name: path.split("/").pop() ?? path,
    isFolder: true,
    size: sorted.reduce((s, c) => s + c.size, 0),
    items: sorted.reduce((s, c) => s + c.items + 1, 0),
    modifiedAt: null,
    children: sorted,
  };
}

const tree = folder("/Home", [
  folder("/Home/Downloads", [
    file("/Home/Downloads/big.iso", 600),
    file("/Home/Downloads/a.txt", 200),
  ]),
  folder("/Home/Music", [file("/Home/Music/song.mp3", 150)]),
  file("/Home/readme.txt", 50),
]);

describe("formatBytes", () => {
  test("units", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBytes(3 * 1024 * 1024 * 1024)).toBe("3.00 GB");
  });
});

describe("formatAge", () => {
  const now = Date.parse("2026-07-16T12:00:00Z");
  test("relative buckets", () => {
    expect(formatAge(null, now)).toBe("—");
    expect(formatAge(now - 3600_000, now)).toBe("Today");
    expect(formatAge(now - 30 * 3600_000, now)).toBe("Yesterday");
    expect(formatAge(now - 8 * 86400_000, now)).toBe("8 days");
    expect(formatAge(now - 90 * 86400_000, now)).toMatch(/\d/); // a real date
  });
});

describe("flattenVisible", () => {
  test("collapsed root shows only the root row", () => {
    const rows = flattenVisible(tree, new Set());
    expect(rows.map((r) => r.node.path)).toEqual(["/Home"]);
    expect(rows[0].frac).toBe(1);
    expect(rows[0].expandable).toBe(true);
  });
  test("expanding reveals size-sorted children with parent fractions", () => {
    const rows = flattenVisible(tree, new Set(["/Home"]));
    expect(rows.map((r) => r.node.path)).toEqual([
      "/Home",
      "/Home/Downloads",
      "/Home/Music",
      "/Home/readme.txt",
    ]);
    expect(rows[1].frac).toBeCloseTo(800 / 1000);
    expect(rows[1].depth).toBe(1);
  });
  test("nested expansion is depth-first", () => {
    const rows = flattenVisible(tree, new Set(["/Home", "/Home/Downloads"]));
    expect(rows.map((r) => r.node.path)).toEqual([
      "/Home",
      "/Home/Downloads",
      "/Home/Downloads/big.iso",
      "/Home/Downloads/a.txt",
      "/Home/Music",
      "/Home/readme.txt",
    ]);
  });
});

describe("findNode", () => {
  test("descends to a nested node by path", () => {
    expect(findNode(tree, "/Home/Downloads/big.iso")?.name).toBe("big.iso");
    expect(findNode(tree, "/Home/Music")?.name).toBe("Music");
    expect(findNode(tree, "/Home")).toBe(tree);
  });
  test("returns null for a path not in the tree", () => {
    expect(findNode(tree, "/Home/Nope")).toBeNull();
    expect(findNode(tree, "/Elsewhere")).toBeNull();
  });
});

describe("ancestorPaths", () => {
  test("walks up to the scan root inclusive", () => {
    expect(ancestorPaths("/Home/Downloads/big.iso", "/Home")).toEqual(["/Home", "/Home/Downloads"]);
    expect(ancestorPaths("/Home", "/Home")).toEqual([]);
  });
});

describe("sunburst", () => {
  const TAU = Math.PI * 2;
  test("ring 1 arcs span the full circle proportionally", () => {
    const arcs = layoutSunburst(tree, { minAngle: 0 });
    const ring1 = arcs.filter((a) => a.ring === 1);
    expect(ring1.map((a) => a.node.path)).toEqual([
      "/Home/Downloads",
      "/Home/Music",
      "/Home/readme.txt",
    ]);
    expect(ring1[0].a0).toBe(0);
    expect(ring1[0].a1).toBeCloseTo((800 / 1000) * TAU);
    expect(ring1[ring1.length - 1].a1).toBeCloseTo(TAU);
    expect(ring1[0].color).toHaveLength(3);
    expect(ring1[0].color.every((channel) => channel >= 0 && channel <= 255)).toBe(true);
  });
  test("dark-mode arc colors preserve hue while raising luminance", () => {
    const light = layoutSunburst(tree, { minAngle: 0, dark: false });
    const dark = layoutSunburst(tree, { minAngle: 0, dark: true });
    expect(dark[0].color.reduce((sum, channel) => sum + channel, 0)).toBeGreaterThan(
      light[0].color.reduce((sum, channel) => sum + channel, 0),
    );
  });
  test("children nest inside the parent's span on the next ring", () => {
    const arcs = layoutSunburst(tree, { minAngle: 0 });
    const dl = arcs.find((a) => a.node.path === "/Home/Downloads");
    const iso = arcs.find((a) => a.node.path === "/Home/Downloads/big.iso");
    expect(iso?.ring).toBe(2);
    expect(
      requiredFixtureValue(
        iso,
        "children nest inside the parent's span on the next ring requires iso",
      ).a0,
    ).toBeGreaterThanOrEqual(
      requiredFixtureValue(
        dl,
        "children nest inside the parent's span on the next ring requires dl",
      ).a0,
    );
    expect(
      requiredFixtureValue(
        iso,
        "children nest inside the parent's span on the next ring requires iso",
      ).a1,
    ).toBeLessThanOrEqual(
      requiredFixtureValue(
        dl,
        "children nest inside the parent's span on the next ring requires dl",
      ).a1 + 1e-9,
    );
  });
  test("slivers below minAngle are dropped", () => {
    const arcs = layoutSunburst(tree, { minAngle: 1 }); // 1 rad — drops small ones
    expect(arcs.some((a) => a.node.path === "/Home/readme.txt")).toBe(false);
  });
  test("hit test maps points back to arcs", () => {
    const arcs = layoutSunburst(tree, { minAngle: 0 });
    const geom = sunburstGeom(400, 400);
    // Center → hub.
    expect(arcAtPoint(arcs, geom, geom.cx, geom.cy)).toBe("hub");
    // A point straight up in ring 1 (angle 0) → the biggest child.
    const r = geom.r0 + geom.ringW / 2;
    const hit = arcAtPoint(arcs, geom, geom.cx, geom.cy - r);
    expect(hit).not.toBeNull();
    expect(hit === "hub" ? null : hit?.node.path).toBe("/Home/Downloads");
    // Outside every ring → null.
    expect(arcAtPoint(arcs, geom, geom.cx, geom.cy - (geom.r0 + geom.ringW * 20))).toBeNull();
  });
});
