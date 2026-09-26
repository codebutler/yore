import { describe, expect, test } from "bun:test";
import { homeSplashLinks } from "./store.ts";
import type { Entry } from "./sections.ts";

describe("homeSplashLinks", () => {
  test("without an Article of the Day: sections, then Surprise Me", () => {
    const links = homeSplashLinks(12345, null);
    expect(links.map((l) => l.title)).toEqual([
      "encyclopedia articles",
      "dictionary",
      "surprise me",
    ]);
    expect(links[0].detail).toBe(`find and view ${(12345).toLocaleString()} articles`);
    expect(links[0].action).toEqual({ type: "section", key: "encyclopedia" });
    expect(links[1].action).toEqual({ type: "section", key: "dictionary" });
    expect(links[2].action).toEqual({ type: "random" });
  });

  test("with an Article of the Day: its row opens that article", () => {
    const aotd: Entry = { id: "a/1", title: "Alexandria <Egypt>", label: "Alexandria <Egypt>" };
    const links = homeSplashLinks(2, aotd);
    expect(links.map((l) => l.title)).toEqual([
      "encyclopedia articles",
      "dictionary",
      "article of the day",
      "surprise me",
    ]);
    // Plain text now — nothing is HTML-escaped.
    expect(links[2].detail).toBe("Alexandria <Egypt>");
    expect(links[2].action).toEqual({ type: "xref", title: "Alexandria <Egypt>" });
  });
});
