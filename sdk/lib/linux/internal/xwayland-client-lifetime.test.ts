import { required as requireFixture } from "../../../std/testing/required.ts";
// Xwayland multiplexes every X window onto one Wayland client. Closing one
// yore-window must not closeClient that connection — that drops DISPLAY=:1
// for the whole guest. Full rule lives next to the safety net in
// sdk/platform/vendors/wayland/compositor.ts.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const compositor = readFileSync(
  join(dir, "../../../platform/vendors/wayland/compositor.ts"),
  "utf8",
);

test("window × safety net must not closeClient (shared Xwayland client)", () => {
  const m = compositor.match(/host\.setCloseAction\(win, \(\) => \{([\s\S]*?)\n    \}\);/);
  expect(m).toBeTruthy();
  const body = requireFixture(m, "xwayland-client-lifetime.test.ts:19: expected m")[1];
  expect(body).toMatch(/type: "request-close"/);
  expect(body).toMatch(/setTimeout/);
  expect(body).not.toMatch(/close-client/);
});

test("destroyGuestClient may still closeClient — the guest ctx is already gone", () => {
  expect(compositor).toMatch(
    /function destroyGuestClient[\s\S]*type: "close-client", clientId: key/,
  );
});

test("get_xdg_surface must not kill Xwayland when a buffer is already attached", () => {
  const gf = readFileSync(join(dir, "../../../../vendor/greenfield/greenfield.mjs"), "utf8");
  expect(gf).toMatch(/Ignoring buffer attached before xdg_surface/);
  const idx = gf.indexOf("getXdgSurface(resource, id, wlSurfaceResource)");
  expect(idx).toBeGreaterThan(0);
  const slice = gf.slice(idx, idx + 900);
  expect(slice).not.toMatch(/postError\(XdgWmBaseError\.invalidSurfaceState/);
});

test("xdg_toplevel onCommit maps even when a buffer is already attached", () => {
  const gf = readFileSync(join(dir, "../../../../vendor/greenfield/greenfield.mjs"), "utf8");
  expect(gf).toMatch(/Mapping xdg_toplevel that already has a buffer/);
  expect(gf).not.toMatch(
    /if \(this\.xdgSurface\.surface\.state\.buffer === void 0 && !this\.added\)/,
  );
  expect(gf).toMatch(
    /if \(!this\.added\) \{[\s\S]*?this\.ensureAdded\(\);[\s\S]*?if \(this\.xdgSurface\.surface\.state\.buffer === void 0\)/,
  );
});
