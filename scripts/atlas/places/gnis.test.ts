import { describe, expect, test } from "bun:test";
import { GNIS_2021_HEADER, emptyGnisRead, placeClass, readGnisFile } from "./gnis.ts";

const HEAD = "\uFEFF" + GNIS_2021_HEADER.join("|");
const line = (id: number, name: string, cls: string, lat: string, lon: string, elev = "") =>
  [
    id,
    name,
    cls,
    "CT",
    "09",
    "Middlesex",
    "007",
    "",
    "",
    lat,
    lon,
    "",
    "",
    "",
    "",
    elev,
    "",
    "Map",
    "",
    "",
  ].join("|");

describe("gnis 2021", () => {
  test("keeps the Places classes and named campgrounds and rest areas", () => {
    expect(placeClass("Summit", "Higby Mountain")).toBe("Summit");
    expect(placeClass("Church", "First Church")).toBeNull();
    expect(placeClass("Locale", "Black Pond Campground")).toBe("Campground");
    expect(placeClass("Locale", "Munds Park Rest Area")).toBe("Rest area");
    expect(placeClass("Locale", "Campground Hill Farm")).toBeNull();
    expect(placeClass("Summit", "Campground Hill")).toBe("Summit");
    expect(placeClass("Historic site", "x")).toBeNull();
  });

  test("reads rows, counts those without coordinates", () => {
    const into = emptyGnisRead();
    readGnisFile(
      [
        HEAD,
        line(1, "Higby Mountain", "Summit", "41.53", "-72.73", "270"),
        line(2, "First Church", "Church", "41.5", "-72.6"),
        line(3, "Lost Lake", "Lake", "0", "0"),
        line(4, "Pine Campground", "Locale", "41.9", "-72.1"),
        "",
      ].join("\r\n"),
      "CT",
      into,
    );
    expect(into.read).toBe(4);
    expect(into.noCoords).toBe(1);
    expect(into.rows.map((r) => [r.name, r.cls, r.elev])).toEqual([
      ["Higby Mountain", "Summit", 270],
      ["Pine Campground", "Campground", null],
    ]);
    expect(into.kept).toEqual({ Summit: 1, Campground: 1 });
    // The neighbour's file lists the same feature again.
    readGnisFile(
      [HEAD, line(1, "Higby Mountain", "Summit", "41.53", "-72.73")].join("\n"),
      "MA",
      into,
    );
    expect(into.duplicate).toBe(1);
    expect(into.rows).toHaveLength(2);
    const ri = emptyGnisRead();
    readGnisFile(
      [HEAD, line(9, "Bald Hill", "Summit", "41.5", "-72.5")].join("\n"),
      "CT",
      ri,
      new Set(["RI"]),
    );
    expect(ri.rows).toHaveLength(0);
    const gu = emptyGnisRead();
    readGnisFile(
      [HEAD, line(10, "Mount Lamlam", "Summit", "13.3", "144.7").replace("|CT|", "|GU|")].join(
        "\n",
      ),
      "GU",
      gu,
    );
    expect([gu.rows.length, gu.otherState]).toEqual([0, 1]);
  });

  test("a changed header or a short row fails", () => {
    expect(() => {
      readGnisFile("FEATURE_ID|NAME\n", "x", emptyGnisRead());
    }).toThrow(/header/);
    expect(() => {
      readGnisFile(`${HEAD}\n1|a|Summit\n`, "x", emptyGnisRead());
    }).toThrow(/fields/);
  });
});
