import { describe, expect, test } from "bun:test";
import { dlm250RoadClass, parseDlm250RouteNames } from "./build-germany-dlm250-edition.ts";

describe("build-germany-dlm250-edition", () => {
  test("maps ATKIS DLM250 Widmung codes to draw and routing classes", () => {
    expect(dlm250RoadClass(1301)).toEqual({ draw: "P", routingClass: "A1" });
    expect(dlm250RoadClass(1303)).toEqual({ draw: "S", routingClass: "A2" });
    expect(dlm250RoadClass(1305)).toEqual({ draw: "A", routingClass: "A3" });
    expect(dlm250RoadClass(1306)).toEqual({ draw: "L", routingClass: "A4" });
    expect(dlm250RoadClass(9999)).toEqual({ draw: "L", routingClass: "A4" });
  });

  test("orders German route numbers ahead of European routes and drops NNNN", () => {
    expect(parseDlm250RouteNames("E40 : A4", "NNNN")).toEqual(["A4", "E40"]);
    expect(parseDlm250RouteNames("E55 : NNNN", null)).toEqual(["E55"]);
    expect(parseDlm250RouteNames("K50; K51", null)).toEqual(["K50", "K51"]);
    expect(parseDlm250RouteNames("NNNN", "Nürburgring, Nordschleife")).toEqual([
      "Nürburgring, Nordschleife",
    ]);
    expect(parseDlm250RouteNames("NNNN", "NNNN")).toEqual([]);
  });
});
