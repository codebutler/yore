import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { plainText, Run } from "../../sdk/gui/styled-text.ts";
import { roadRef } from "./itinerary.ts";
import { roadLabel, shieldRun, shieldSpec } from "./shields.ts";
import { buildTigerNetwork } from "./tiger/topology.ts";

test("an Interstate is the blue shield, spoken in full", () => {
  const road = { kind: "I" as const, number: "80", name: "80" };
  expect(shieldSpec(road)).toEqual({
    icon: "shield-interstate",
    label: "80",
    spoken: "Interstate 80",
  });
  const value = shieldRun(road);
  expect(value).toBeInstanceOf(Run);
  expect(plainText(value)).toBe("80");
});

test("a US route is the US badge", () => {
  const road = { kind: "US" as const, number: "30", name: "30" };
  expect(shieldSpec(road)).toEqual({ icon: "shield-us", label: "30", spoken: "US Route 30" });
});

test("a state route is the oval", () => {
  const road = { kind: "S" as const, number: "1", name: "1" };
  expect(shieldSpec(road)).toEqual({ icon: "shield-state", label: "1", spoken: "State Route 1" });
});

test("a road with only a name is its name", () => {
  expect(shieldSpec({ kind: "O", name: "Lincoln Hwy" })).toBeNull();
  expect(shieldRun({ kind: "O", name: "Lincoln Hwy" })).toBe("Lincoln Hwy");
  // A numbered kind with no number is its name too.
  expect(shieldRun({ kind: "US", name: "Main St" })).toBe("Main St");
  // A ferry is never a shield.
  expect(shieldRun({ kind: "F", number: "5", name: "5" })).toBe("5");
});

test("a road as sign text", () => {
  expect(roadLabel({ kind: "I", number: "25", name: "25" })).toBe("I-25");
  expect(roadLabel({ kind: "US", number: "6", name: "6" })).toBe("US 6");
  expect(roadLabel({ kind: "S", number: "1", name: "1" })).toBe("SR 1");
  expect(roadLabel({ kind: "O", name: "Ocean Hwy" })).toBe("Ocean Hwy");
});

test("an alternate route keeps its own shield: CT 17 Alt", () => {
  // A TIGER chain filed "State Hwy 17 (Alt)" is shown as "17 Alt" (names.ts).
  const { net } = buildTigerNetwork([
    {
      tlid: 1,
      cls: "A3",
      identities: ["S17ALT"],
      pts: [
        [-72_600_000, 41_500_000],
        [-72_590_000, 41_500_000],
      ],
      ends: [0, 0],
      road: { name: "17 Alt", lvl: "S", identity: "S17ALT" },
    },
  ]);
  const road = roadRef(net, 0);
  expect(road).toEqual({ kind: "S", number: "17 Alt", name: "17 Alt" });
  expect(shieldSpec(road)).toEqual({
    icon: "shield-state",
    label: "17 Alt",
    spoken: "State Route 17 Alternate",
  });
  expect(roadLabel(road)).toBe("SR 17 Alt");
});

test("business, bypass and secondary routes keep their own shields", () => {
  const net = (name: string, lvl: "US" | "S", identity: string) =>
    buildTigerNetwork([
      {
        tlid: 1,
        cls: "A3",
        identities: [identity],
        pts: [
          [-72_600_000, 41_500_000],
          [-72_590_000, 41_500_000],
        ],
        ends: [0, 0],
        road: { name, lvl, identity },
      },
    ]).net;
  const bus = roadRef(net("1 Bus", "US", "US1BUS"), 0);
  expect(bus).toEqual({ kind: "US", number: "1 Bus", name: "1 Bus" });
  expect(shieldSpec(bus)).toEqual({
    icon: "shield-us",
    label: "1 Bus",
    spoken: "US Route 1 Business",
  });
  expect(roadLabel(bus)).toBe("US 1 Bus");
  expect(
    requiredFixtureValue(
      shieldSpec(roadRef(net("30 Byp", "US", "US30BYP"), 0)),
      'expected shieldSpec(roadRef(net("30 Byp", "US", "US30BYP"), 0))',
    ).spoken,
  ).toBe("US Route 30 Bypass");
  const sc = roadRef(net("S-10-123", "S", "SS-10-123"), 0);
  expect(sc).toEqual({ kind: "S", number: "S-10-123", name: "S-10-123" });
  expect(requiredFixtureValue(shieldSpec(sc), "expected shieldSpec(sc)").label).toBe("S-10-123");
});
