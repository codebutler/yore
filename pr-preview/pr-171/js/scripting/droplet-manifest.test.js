// @ts-nocheck
import { describe, expect, test } from "bun:test";
import {
  DROPLETS_DIR,
  dropletStem,
  dropletIdForStem,
  isDropletId,
  isDropletEntry,
  dropletIdForEntry,
  detectHandlers,
} from "./droplet-manifest.js";

describe("dropletStem", () => {
  test("strips .wren", () => {
    expect(dropletStem("AutoOrganize.wren")).toBe("AutoOrganize");
    expect(dropletStem("auto.WREN")).toBe("auto");
  });
  test("passes through non-wren names", () => {
    expect(dropletStem("Readme.txt")).toBe("Readme.txt");
    expect(dropletStem("")).toBe("");
  });
});

describe("droplet ids", () => {
  test("round-trip", () => {
    const id = dropletIdForStem("AutoOrganize");
    expect(id).toBe("droplet:AutoOrganize");
    expect(isDropletId(id)).toBe(true);
    expect(isDropletId("scribe")).toBe(false);
    expect(isDropletId(null)).toBe(false);
  });
});

describe("isDropletEntry / dropletIdForEntry", () => {
  test("synthesized .app entry", () => {
    const entry = { type: "app", appId: "droplet:Auto", path: "/Apps/Droplets/Auto.app" };
    expect(isDropletEntry(entry)).toBe(true);
    expect(dropletIdForEntry(entry)).toBe("droplet:Auto");
  });
  test("wren record stamped by Save as Droplet", () => {
    const entry = {
      type: "wren",
      creator: "droplet:Auto",
      path: DROPLETS_DIR + "/Auto.wren",
    };
    expect(isDropletEntry(entry)).toBe(true);
    expect(dropletIdForEntry(entry)).toBe("droplet:Auto");
  });
  test("plain scribe-owned wren file is not a droplet route", () => {
    const entry = { type: "wren", creator: "scribe", path: DROPLETS_DIR + "/Auto.wren" };
    expect(isDropletEntry(entry)).toBe(false);
    expect(dropletIdForEntry(entry)).toBe(null);
  });
  test("non-app entries", () => {
    expect(isDropletEntry(null)).toBe(false);
    expect(isDropletEntry({ type: "app", appId: "mail" })).toBe(false);
  });
});

describe("detectHandlers", () => {
  test("finds statics inside class Main", () => {
    const src = [
      "class Main {",
      "  static onRun() {",
      '    System.print("hi")',
      "  }",
      "  static onOpen(path) {",
      "    VFS.read(path)",
      "  }",
      "}",
    ].join("\n");
    expect(detectHandlers(src)).toEqual({
      onRun: true,
      onOpen: true,
      onIdle: false,
      onQuit: false,
    });
  });
  test("onIdle and onQuit", () => {
    const src = "class Main {\n  static onIdle() {}\n  static onQuit() {}\n}";
    expect(detectHandlers(src)).toEqual({
      onRun: false,
      onOpen: false,
      onIdle: true,
      onQuit: true,
    });
  });
  test("no Main class → all false even when method names appear", () => {
    const src = "class Helper {\n  static onRun() {}\n}";
    expect(detectHandlers(src).onRun).toBe(false);
  });
  test("plain script → all false", () => {
    expect(detectHandlers('System.print("hi")')).toEqual({
      onRun: false,
      onOpen: false,
      onIdle: false,
      onQuit: false,
    });
  });
  test("onOpen requires an argument", () => {
    const src = "class Main {\n  static onOpen() {}\n}";
    expect(detectHandlers(src).onOpen).toBe(false);
  });
});
