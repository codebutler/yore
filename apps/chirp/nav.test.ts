import { describe, expect, test } from "bun:test";
import { createChirpNav } from "./nav.ts";

describe("chirp nav", () => {
  test("starts on Home with no breadcrumb", () => {
    const nav = createChirpNav();
    expect(nav.tab.get()).toBe("home");
    expect(nav.view.get()).toBe("home");
    expect(nav.crumb.get()).toBeNull();
  });

  test("a drill-in keeps the tab and shows where back goes", () => {
    const nav = createChirpNav();
    nav.drill("thread", "Thread");
    expect(nav.tab.get()).toBe("home");
    expect(nav.view.get()).toBe("thread");
    expect(nav.crumb.get()).toEqual({ backLabel: "Home", title: "Thread" });
    nav.drill("profile", "alice");
    expect(nav.crumb.get()).toEqual({ backLabel: "Thread", title: "alice" });
    nav.back();
    expect(nav.view.get()).toBe("thread");
    nav.back();
    expect(nav.view.get()).toBe("home");
    expect(nav.crumb.get()).toBeNull();
    nav.back();
    expect(nav.view.get()).toBe("home");
  });

  test("picking the selected tab again returns to its own view", () => {
    const nav = createChirpNav();
    nav.selectTab("network");
    nav.drill("hashtag", "#retro");
    nav.selectTab("network");
    expect(nav.view.get()).toBe("network");
    expect(nav.crumb.get()).toBeNull();
  });

  test("a menu view selects no tab and goes back to the last tab", () => {
    const nav = createChirpNav();
    nav.selectTab("mentions");
    nav.openMenuView("bookmarks", "Bookmarks");
    expect(nav.tab.get()).toBeNull();
    expect(nav.crumb.get()).toEqual({ backLabel: "Mentions", title: "Bookmarks" });
    nav.drill("thread", "Thread");
    nav.back();
    expect(nav.view.get()).toBe("bookmarks");
    expect(nav.tab.get()).toBeNull();
    nav.back();
    expect(nav.view.get()).toBe("mentions");
    expect(nav.tab.get()).toBe("mentions");
  });

  test("retitle renames the current place", () => {
    const nav = createChirpNav();
    nav.drill("profile", "a1cea1ce");
    nav.retitle("alice");
    expect(nav.crumb.get()).toEqual({ backLabel: "Home", title: "alice" });
  });
});
