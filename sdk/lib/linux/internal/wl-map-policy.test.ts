import { expect, test } from "bun:test";
import {
  bufferLooksLikeClient,
  clientDisplayTitle,
  clientDrawsDecorations,
  geometryLooksLikeCsd,
  hideFromTaskbar,
  shouldMapToplevel,
} from "../../../platform/vendors/wayland/map-policy.ts";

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
  expect(shouldMapToplevel({ title: "", bufferWidth: 24, bufferHeight: 24 })).toBe(false);
  expect(shouldMapToplevel({ title: "", bufferWidth: 32, bufferHeight: 32 })).toBe(false);
  expect(shouldMapToplevel({ title: "", bufferWidth: 24, bufferHeight: 100 })).toBe(true);
  expect(shouldMapToplevel({ title: "", bufferWidth: 360, bufferHeight: 140 })).toBe(true);
});

test("untitled mapped surfaces stay off the taskbar", () => {
  expect(hideFromTaskbar("")).toBe(true);
  expect(hideFromTaskbar("XChat")).toBe(false);
});

test("explicit client mode is CSD; silent/server without insets is SSD", () => {
  expect(clientDrawsDecorations("client")).toBe(true);
  expect(clientDrawsDecorations("server")).toBe(false);
  expect(clientDrawsDecorations(undefined)).toBe(false);
  expect(clientDrawsDecorations(null)).toBe(false);
});

test("window-geometry shadow insets mean the client is already drawing CSD", () => {
  const gtkCsd = { x: 17, y: 17, width: 366, height: 398 };
  expect(geometryLooksLikeCsd(gtkCsd, 400, 432)).toBe(true);
  expect(clientDrawsDecorations(undefined, gtkCsd, 400, 432)).toBe(true);
  // GTK ignored a server configure and kept its headerbar — still CSD.
  expect(clientDrawsDecorations("server", gtkCsd, 400, 432)).toBe(true);
});

test("geometry equal to the buffer is SSD (X11 / xeyes / XChat)", () => {
  const full = { x: 0, y: 0, width: 640, height: 480 };
  expect(geometryLooksLikeCsd(full, 640, 480)).toBe(false);
  expect(clientDrawsDecorations(undefined, full, 640, 480)).toBe(false);
  expect(geometryLooksLikeCsd(undefined, 640, 480)).toBe(false);
  expect(geometryLooksLikeCsd({ x: 1, y: 1, width: 638, height: 478 }, 640, 480)).toBe(false);
});
