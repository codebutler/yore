import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import {
  alongResult,
  ADDRESS_NOTE_ID,
  countLine,
  findRows,
  findTotal,
  firstHit,
  goToTarget,
  moveSelection,
} from "./find-model.ts";
import type { Hit, SearchResult } from "./search-index.ts";
import { alongRoute } from "./places/along-route.ts";

const hit = (id: string): Hit => ({ id, label: id, detail: "", marks: [], lon: 1, lat: 2 });
const result: SearchResult = {
  total: 3,
  groups: [
    { kind: "cities", items: [hit("a"), hit("b")] },
    { kind: "highways", items: [hit("c")] },
  ],
};

test("rows carry a header per group", () => {
  const rows = findRows(result);
  expect(rows.map((r) => r.id)).toEqual(["hdr:cities", "a", "b", "hdr:highways", "c"]);
  expect(requiredFixtureValue(rows[0], "expected rows[0]").label).toBe("Cities");
  expect(firstHit(rows)).toBe("a");
});

test("selection skips headers and clamps", () => {
  const rows = findRows(result);
  expect(moveSelection(rows, "a", 1)).toBe("b");
  expect(moveSelection(rows, "b", 1)).toBe("c");
  expect(moveSelection(rows, "c", 1)).toBe("c");
  expect(moveSelection(rows, "a", -1)).toBe("a");
  expect(moveSelection(rows, null, 1)).toBe("a");
  expect(moveSelection([], null, 1)).toBeNull();
});

test("go to uses the selection, else the first hit", () => {
  const rows = findRows(result);
  expect(goToTarget(rows, "c")?.id).toBe("c");
  expect(goToTarget(rows, null)?.id).toBe("a");
  expect(goToTarget(rows, "hdr:cities")?.id).toBe("a");
  expect(goToTarget([], null)).toBeNull();
});

test("count line", () => {
  expect(countLine(0)).toBe("No matches");
  expect(countLine(1)).toBe("1 match · Enter goes to the first");
  expect(countLine(7)).toBe("7 matches · Enter goes to the first");
});

test("address rows", () => {
  const addr: Hit = {
    id: "addr:1:L:199",
    label: "199 Cow Hill Rd",
    detail: "Clinton, CT 06413",
    marks: [],
    lon: -72.55,
    lat: 41.32,
  };
  // Listed first, after a typed coordinate, counted in the total.
  const rows = findRows(result, { kind: "hits", hits: [addr] });
  expect(rows.map((r) => r.id)).toEqual([
    "hdr:addresses",
    "addr:1:L:199",
    "hdr:cities",
    "a",
    "b",
    "hdr:highways",
    "c",
  ]);
  expect(requiredFixtureValue(rows[0], "expected rows[0]").label).toBe("Addresses");
  expect(firstHit(rows)).toBe("addr:1:L:199");
  expect(goToTarget(rows, null)?.id).toBe("addr:1:L:199");
  expect(findTotal(result, { kind: "hits", hits: [addr] })).toBe(4);
  const coord: SearchResult = {
    total: 1,
    groups: [{ kind: "coordinates", items: [hit("coord:1,2")] }],
  };
  expect(findRows(coord, { kind: "hits", hits: [addr] }).map((r) => r.id)).toEqual([
    "hdr:coordinates",
    "coord:1,2",
    "hdr:addresses",
    "addr:1:L:199",
  ]);
  // Nothing to list: one dim, unselectable row saying why.
  const missing = findRows(result, { kind: "notFound", year: 1992 });
  const note = requiredFixtureValue(
    missing.find((r) => r.id === ADDRESS_NOTE_ID),
    "expected missing.find((r) => r.id === ADDRESS_NOTE_ID)",
  );
  expect(note.label).toBe("Not found in the 1992 map");
  expect(note.header).toBe(true);
  expect(requiredFixtureValue(missing[0], "expected missing[0]").id).toBe(ADDRESS_NOTE_ID);
  expect(firstHit(missing)).toBe("a");
  expect(moveSelection(missing, "a", -1)).toBe("a");
  expect(findRows({ total: 0, groups: [] }, { kind: "needLocality" }).map((r) => r.label)).toEqual([
    "Add a town or ZIP code to find a street address.",
  ]);
  expect(findTotal(result, { kind: "needLocality" })).toBe(3);
});

test("needTiger row on base", () => {
  const rows = findRows({ total: 0, groups: [] }, { kind: "needTiger" });
  expect(rows).toEqual([
    {
      id: ADDRESS_NOTE_ID,
      label: "Street addresses need a TIGER edition — choose one in Layers.",
      detail: "",
      marks: [],
      header: true,
      hit: null,
    },
  ]);
  expect(firstHit(rows)).toBeNull();
  expect(goToTarget(rows, ADDRESS_NOTE_ID)).toBeNull();
  expect(
    requiredFixtureValue(
      findRows({ total: 0, groups: [] }, { kind: "noAddressData", year: 2000 })[0],
      'expected findRows({ total: 0, groups: [] }, { kind: "noAddressData", year: 2000',
    ).label,
  ).toBe("The installed 2000 disc has no street addresses.");
});

test("Former places is a group after Highways", () => {
  const rows = findRows({
    total: 3,
    groups: [
      { kind: "cities", items: [hit("a")] },
      { kind: "highways", items: [hit("c")] },
      { kind: "former", items: [hit("former:1")] },
    ],
  });
  expect(rows.map((r) => r.id)).toEqual([
    "hdr:cities",
    "a",
    "hdr:highways",
    "c",
    "hdr:former",
    "former:1",
  ]);
  expect(rows.find((r) => r.id === "hdr:former")?.label).toBe("Former places");
});

test("alongResult narrows cities to the route, in route order, and keeps highways", () => {
  const route = alongRoute([
    [-105, 40],
    [-100, 40],
  ]);
  if (!route) throw new Error("no route");
  const hit = (id: string, label: string, lon: number, lat: number): Hit => ({
    id,
    label,
    detail: "CO",
    marks: [],
    lon,
    lat,
  });
  const result: SearchResult = {
    groups: [
      {
        kind: "cities",
        items: [
          hit("c1", "Far", -101, 45),
          hit("c2", "East", -101, 40.01),
          hit("c3", "West", -104, 40),
        ],
      },
      { kind: "places", items: [hit("p1", "Rest", -103, 40)] },
      { kind: "businesses", items: [hit("biz:1:0", "Diner", -103, 40)] },
      { kind: "highways", items: [hit("h1", "I-76", -103, 41)] },
    ],
    total: 5,
  };
  const r = alongResult(result, route, 5, 50, 7, 40);
  expect(r.groups.map((g) => [g.kind, g.items.map((h) => h.label)])).toEqual([
    ["cities", ["West", "East"]],
    ["places", ["Rest"]],
    ["businesses", ["Diner"]],
    ["highways", ["I-76"]],
  ]);
  expect(r.groups[0]?.items[0]?.detail).toBe("mile 53 · on route · CO");
  expect(r.total).toBe(2 + 7 + 40 + 1);
  expect(alongResult(result, route, 5, 1, 7).groups.map((g) => g.items.length)).toEqual([1]);
});

test("suggested streets join the Addresses group; a dimmed one is never the first, nor hides the note", () => {
  const street = (id: string, dim: boolean) => ({
    ...hit(id),
    detail: "Clinton, CT 06413",
    dim,
    house: dim ? null : 199,
    town: "Clinton",
  });
  const fits = findRows(result, { kind: "needLocality" }, [street("s1", false)]);
  expect(fits.map((r) => r.id)).toEqual([
    "hdr:addresses",
    "s1",
    "hdr:cities",
    "a",
    "b",
    "hdr:highways",
    "c",
  ]);
  expect(firstHit(fits)).toBe("s1");
  // Not address-shaped: the streets come last.
  expect(
    findRows(result, null, [street("s1", false)], false)
      .map((r) => r.id)
      .at(-1),
  ).toBe("s1");
  // Every street dimmed: the address's own note stays, and Enter skips them.
  const empty: SearchResult = { total: 0, groups: [] };
  const dimmed = findRows(empty, { kind: "notFound", year: 1992 }, [street("s2", true)]);
  expect(dimmed.map((r) => r.id)).toEqual([ADDRESS_NOTE_ID, "hdr:addresses", "s2"]);
  expect(dimmed.find((r) => r.id === "s2")?.dim).toBe(true);
  expect(firstHit(dimmed)).toBeNull();
  expect(goToTarget(dimmed, null)).toBeNull();
});
