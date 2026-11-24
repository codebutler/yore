import { expect, test } from "bun:test";
import {
  APP_ROW,
  componentTree,
  describeRow,
  firstRow,
  groupIds,
  initialChecks,
  pickedPackages,
  spaceRequired,
  toggleRow,
  type ComponentSpec,
  type ComponentsRequest,
} from "./components.ts";

const MB = 1_000_000;
const components: ComponentSpec[] = [
  { pkgId: "base", title: "Base Disc", optional: true, state: "missing", totalBytes: 2 * MB },
  {
    pkgId: "y1990",
    title: "Maps 1990",
    label: "1990",
    group: "Street maps",
    optional: true,
    state: "current",
    totalBytes: 400 * MB,
  },
  {
    pkgId: "y1995",
    title: "Maps 1995",
    label: "1995",
    group: "Street maps",
    optional: true,
    state: "missing",
    totalBytes: 14 * MB,
    description: "1995 · highways only.",
  },
  {
    pkgId: "y1999",
    title: "Maps 1999",
    label: "1999",
    group: "Street maps",
    optional: true,
    state: "stale",
    totalBytes: 500 * MB,
  },
  {
    pkgId: "places",
    title: "Places",
    group: "Extras",
    optional: true,
    state: "missing",
    totalBytes: 18 * MB,
  },
  {
    pkgId: "y2000",
    title: "Maps 2000",
    label: "2000",
    group: "Street maps",
    optional: true,
    state: "missing",
    unavailable: "Not published yet",
  },
  { pkgId: "core", title: "Core", optional: false, state: "missing", totalBytes: 1 * MB },
];
const request: ComponentsRequest = { appTitle: "Maps", includeApp: true, components };

test("groups gather their members where the first one sits; ungrouped rows stay at the top", () => {
  const tree = componentTree(request, initialChecks(components));
  expect(tree.map((n) => n.label)).toEqual([
    "Maps (required)",
    "Base Disc",
    "Street maps",
    "Extras",
    "Core",
  ]);
  expect(tree[2]?.children?.map((n) => n.label)).toEqual(["1990", "1995", "1999", "2000"]);
  expect(groupIds(request)).toEqual(["group:Street maps", "group:Extras"]);
});

test("the app and required rows are greyed and checked; installed and stale rows start checked", () => {
  const checks = initialChecks(components);
  expect([...checks].sort()).toEqual(["core", "y1990", "y1999"]);
  const tree = componentTree(request, checks);
  expect(tree[0]).toMatchObject({ id: APP_ROW, check: "on", checkDisabled: true });
  expect(tree[4]).toMatchObject({ label: "Core", check: "on", checkDisabled: true });
  const years = tree[2]?.children ?? [];
  expect(years.map((n) => [n.check, n.checkDisabled, n.detail])).toEqual([
    ["on", true, "Installed"],
    ["off", false, "14.0 MB"],
    ["on", false, "Update"],
    ["off", true, "Not published yet"],
  ]);
});

test("a group with some members checked is partly checked; checking it checks every member it may", () => {
  let checks = initialChecks(components);
  expect(componentTree(request, checks)[2]?.check).toBe("mixed");
  checks = toggleRow(request, checks, "group:Street maps", true);
  // The unpublished year cannot be checked and does not count.
  expect([...checks].sort()).toEqual(["core", "y1990", "y1995", "y1999"]);
  expect(componentTree(request, checks)[2]?.check).toBe("on");
  checks = toggleRow(request, checks, "group:Street maps", false);
  // The installed year is locked on.
  expect([...checks].sort()).toEqual(["core", "y1990"]);
  expect(componentTree(request, checks)[2]?.check).toBe("mixed");
  checks = toggleRow(request, checks, "group:Extras", true);
  expect(componentTree(request, checks)[3]?.check).toBe("on");
});

test("a row toggles alone; locked rows and the app do not change", () => {
  let checks = initialChecks(components);
  checks = toggleRow(request, checks, "pkg:y1995", true);
  checks = toggleRow(request, checks, "pkg:core", false);
  checks = toggleRow(request, checks, "pkg:y1990", false);
  checks = toggleRow(request, checks, APP_ROW, false);
  expect([...checks].sort()).toEqual(["core", "y1990", "y1995", "y1999"]);
});

test("space required sums the checked rows that download; installed rows cost nothing", () => {
  let checks = initialChecks(components);
  expect(spaceRequired(components, checks)).toBe(501 * MB);
  checks = toggleRow(request, checks, "pkg:base", true);
  expect(spaceRequired(components, checks)).toBe(503 * MB);
});

test("a requested row starts checked and highlighted; unavailable rows are never picked", () => {
  const asked = components.map((c) => (c.pkgId === "places" ? { ...c, selected: true } : c));
  const req = { ...request, components: asked };
  const checks = initialChecks(asked);
  expect(checks.has("places")).toBe(true);
  expect(firstRow(req)).toBe("pkg:places");
  expect(firstRow(request)).toBe(APP_ROW);
  expect(pickedPackages(asked, new Set([...checks, "y2000"]))).toEqual([
    "y1990",
    "y1999",
    "places",
    "core",
  ]);
});

test("the description box names the row and says what it is", () => {
  const checks = initialChecks(components);
  expect(describeRow(request, checks, "pkg:y1995")).toEqual({
    title: "1995",
    text: "1995 · highways only. Downloads 14.0 MB.",
  });
  expect(describeRow(request, checks, "pkg:y1999").text).toBe("An update is available.");
  expect(describeRow(request, checks, "group:Street maps").text).toBe("2 of 4 selected.");
  expect(describeRow(request, checks, APP_ROW).title).toBe("Maps");
});
