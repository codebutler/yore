import { required as requireFixture } from "../../../std/testing/required.ts";
// Mechanical forbid: the host must not type guest env or daemons onto an hvc.
// Full rule: `.claude/rules/linux.md` ("NO host-typed guest input").
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const kernel = readFileSync(join(dir, "../../linux.ts"), "utf8");

test("kernel-service must not inject login-shell env or image-owned daemons", () => {
  expect(kernel).not.toMatch(/seedDisplayEnv/);
  expect(kernel).not.toMatch(/GUEST_DISPLAY_EXPORT/);
  expect(kernel).not.toMatch(/seededDisplayEnv/);
  expect(kernel).not.toMatch(/\/root\/\.profile/);
  expect(kernel).not.toMatch(/GDK_USE_XSHM/);
  expect(kernel).not.toMatch(/QT_X11_NO_MITSHM/);
  expect(kernel).not.toMatch(/waylandproxyd/);
});

test("console.write payloads must not export env or prefix DISPLAY", () => {
  const writes = [...kernel.matchAll(/\.write\(([^;]+)\)/g)].map((m) => m[1]);
  expect(writes.length).toBeGreaterThan(0);
  for (const w of writes) {
    expect(w).not.toMatch(/export\s+/);
    expect(w).not.toMatch(/DISPLAY\s*=/);
    expect(w).not.toMatch(/WAYLAND_DISPLAY/);
    expect(w).not.toMatch(/XDG_RUNTIME_DIR/);
  }
});

test("launchGuestApp must be `( ${cmd} & )` with no env prefix", () => {
  expect(kernel).toMatch(/\.write\(`\( \$\{cmd\} & \)\\n`\)/);
});

test("unkernel launches apps with the guest-owned login environment", () => {
  for (const path of [
    "unkernel-service.ts",
    "../../../platform/vendors/unkernel/detached-app.ts",
    "../../../platform/vendors/unkernel/engine-worker.ts",
  ]) {
    const source = readFileSync(join(dir, path), "utf8").replace(/^\s*\/\/.*$/gm, "");
    expect(source).not.toMatch(
      /\b(?:DISPLAY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|GDK_USE_XSHM|QT_X11_NO_MITSHM)\b|\/(?:root\/\.profile|etc\/profile)|\b(?:waylandproxyd|sommelier|ninepd)\b/,
    );
  }
});

test("installed metadata commits only after its disk frames", () => {
  const body = kernel.match(
    /async function persistStateDiskBody\(\): Promise<void> \{([\s\S]*?)\n  \}/,
  )?.[1];
  expect(body).toBeDefined();
  expect(
    requireFixture(body, "no-typed-guest-env.test.ts:41: expected body").indexOf(
      "await prepareBootMirrorState()",
    ),
  ).toBeGreaterThan(-1);
  expect(
    requireFixture(body, "no-typed-guest-env.test.ts:42: expected body").indexOf(
      "await appendStateDiskOverlay",
    ),
  ).toBeGreaterThan(-1);
  expect(
    requireFixture(body, "no-typed-guest-env.test.ts:43: expected body").indexOf(
      "await appendStateDiskOverlay",
    ),
  ).toBeLessThan(
    requireFixture(body, "no-typed-guest-env.test.ts:44: expected body").indexOf(
      "await saveLinuxState(preparedInstall.state",
    ),
  );
});

test("pagehide snapshots the worker disk synchronously before persistence", () => {
  const body = kernel.match(/function flushCachedDiskOnPageHide\(\) \{([\s\S]*?)\n  \}/)?.[1];
  expect(body).toBeDefined();
  expect(
    requireFixture(body, "no-typed-guest-env.test.ts:51: expected body").indexOf(
      "captureStateDiskDelta()",
    ),
  ).toBeGreaterThan(-1);
  expect(
    requireFixture(body, "no-typed-guest-env.test.ts:52: expected body").indexOf(
      "captureStateDiskDelta()",
    ),
  ).toBeLessThan(
    requireFixture(body, "no-typed-guest-env.test.ts:53: expected body").indexOf(
      "persistStateDisk()",
    ),
  );
});

test("first install defers interval snapshots until its final durable commit", () => {
  const body = kernel.match(/function scheduleDiskAutosave\(\) \{([\s\S]*?)\n  \}/)?.[1];
  expect(body).toBeTruthy();
  expect(body).toContain("if (!stateDiskInstalled) return;");
  expect(body.indexOf("if (!stateDiskInstalled) return;")).toBeLessThan(
    body.indexOf("debounceTimer = setTimeout"),
  );
  const interval = kernel.match(/function startDiskAutosave\(\) \{([\s\S]*?)\n  \}/)?.[1];
  expect(interval).toBeTruthy();
  expect(interval).toContain("if (stateDiskInstalled) void persistStateDisk();");
});
