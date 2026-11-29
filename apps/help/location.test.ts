import { describe, expect, test } from "bun:test";
import {
  locationCrumbs,
  locationSuggestions,
  resolveLocation,
  sectionPage,
  type Outline,
} from "./store.ts";

// A small Contents: Toolkit ▸ (Overview, Widgets ▸ (Button, Slider)), Welcome.
const outline: Outline = {
  nodes: [],
  labelOf: new Map([
    ["toolkit", "Toolkit"],
    ["toolkit:overview", "Overview"],
    ["widgets", "Widgets"],
    ["button", "Button"],
    ["slider", "Slider"],
    ["welcome", "Welcome"],
  ]),
  parentOf: new Map([
    ["toolkit:overview", "toolkit"],
    ["widgets", "toolkit"],
    ["button", "widgets"],
    ["slider", "widgets"],
  ]),
  leaves: [
    { id: "toolkit:overview", label: "Overview" },
    { id: "button", label: "Button" },
    { id: "slider", label: "Slider" },
    { id: "welcome", label: "Welcome" },
  ],
};

describe("Help's Location field", () => {
  test("a section opens its own Overview; one without is no page", () => {
    expect(sectionPage(outline, "toolkit")).toBe("toolkit:overview");
    expect(sectionPage(outline, "widgets")).toBeNull();
  });

  test("crumbs are the sections (a link where it has a page), then the page", () => {
    expect(locationCrumbs(outline, "slider")).toEqual([
      { label: "Toolkit", address: "toolkit:overview" },
      { label: "Widgets" },
      { label: "Slider" },
    ]);
    expect(locationCrumbs(outline, "welcome")).toEqual([{ label: "Welcome" }]);
  });

  test("typing suggests pages by title, with their sections", () => {
    expect(locationSuggestions(outline, "sli")).toEqual([
      { address: "slider", label: "Slider", detail: "Toolkit / Widgets" },
    ]);
    expect(locationSuggestions(outline, " ")).toEqual([]);
  });

  test("a typed location is an id, a title, or the best match", () => {
    expect(resolveLocation(outline, "slider")).toBe("slider");
    expect(resolveLocation(outline, "BUTTON")).toBe("button");
    expect(resolveLocation(outline, "welc")).toBe("welcome");
    expect(resolveLocation(outline, "zzz")).toBeNull();
  });
});
