import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { checkEuropeDisc } from "../mappoint/europe-disc-check.ts";

const root = new URL("../../../test-fixtures/", import.meta.url);
const slug = "atlas-europe-2005-amsterdam-utrecht";

test("Europe 2005 draws and finds the surveyed Damrak and its cities", async () => {
  const bytes = readFileSync(new URL(slug + ".iso", root));
  const pin = JSON.parse(readFileSync(new URL("tiger/pins/" + slug + ".json", root), "utf8")) as {
    bytes: number;
    sha256: string;
    places: number;
    chains: number;
  };
  expect(bytes.length).toBe(pin.bytes);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(pin.sha256);
  expect(await checkEuropeDisc(bytes)).toMatchObject({
    meta: {
      region: "europe",
      datum: "WGS84",
      volumeLabel: "Atlas EUR 2005",
      tiger: { codes: "regional", year: 2005 },
    },
    chains: pin.chains,
    places: pin.places,
    classes: ["A", "L"],
    names: 8807,
  });
});
