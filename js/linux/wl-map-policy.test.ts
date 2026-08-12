import { expect, test } from "bun:test";
import {
  bufferLooksLikeClient,
  clientDisplayTitle,
  clientDrawsDecorations,
  hideFromTaskbar,
  shouldMapToplevel,
} from "./wl-map-policy.ts";

test("clientDisplayTitle uses set_title and never invents Wayland", () => {
  expect(clientDisplayTitle(undefined)).toBe("");
  expect(clientDisplayTitle({})).toBe("");
  expect(clientDisplayTitle({ appId: "Xwayland" })).toBe("");
  expect(clientDisplayTitle({ title: "  ", appId: "xchat" })).toBe("");
  expect(clientDisplayTitle({ title: "XEYES" })).toBe("XEYES");
  expect(clientDisplayTitle({ title: "  EYES  ", appId: "wl-eyes" })).toBe("EYES");
});

test("1×1 (and smaller) buffers are not client windows", () => {
  expect(bufferLooksLikeClient(1, 1)).toBe(false);
  expect(bufferLooksLikeClient(0, 0)).toBe(false);
  expect(bufferLooksLikeClient(1, 200)).toBe(false);
  expect(bufferLooksLikeClient(200, 1)).toBe(false);
  expect(bufferLooksLikeClient(200, 200)).toBe(true);
  expect(bufferLooksLikeClient(2, 2)).toBe(true);
});

test("map a titled toplevel even before the first real buffer", () => {
  expect(shouldMapToplevel({ title: "XEYES" })).toBe(true);
  expect(shouldMapToplevel({ title: "XEYES", bufferWidth: 1, bufferHeight: 1 })).toBe(true);
});

test("map an untitled toplevel only once it has a real buffer", () => {
  expect(shouldMapToplevel({ title: "" })).toBe(false);
  expect(shouldMapToplevel({ title: "", bufferWidth: 1, bufferHeight: 1 })).toBe(false);
  expect(shouldMapToplevel({ title: "", bufferWidth: 360, bufferHeight: 140 })).toBe(true);
});

test("untitled mapped surfaces stay off the taskbar", () => {
  expect(hideFromTaskbar("")).toBe(true);
  expect(hideFromTaskbar("XChat")).toBe(false);
});

test("only an explicit client decoration mode is CSD", () => {
  expect(clientDrawsDecorations("client")).toBe(true);
  expect(clientDrawsDecorations("server")).toBe(false);
  expect(clientDrawsDecorations(undefined)).toBe(false);
  expect(clientDrawsDecorations(null)).toBe(false);
});
