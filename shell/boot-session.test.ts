import { expect, test } from "bun:test";
import { bindBootPresentation } from "../sdk/platform/boot-presentation.ts";
import { bindMobileHost } from "../sdk/platform/mobile.ts";
import { mountBootCurtain, showLogin } from "./boot-session.ts";

// Boot's selected hosts and curtain cache are process scoped. Exercise the
// failure in a child so it cannot leave a stale curtain in another fixture.
if (process.env.PC_BOOT_PANEL_FAILURE === "1") {
  test("a mobile login panel mount failure rejects instead of leaving boot pending", async () => {
    const releaseMobile = bindMobileHost({
      initializeShell: () => true,
      coarsePointer: () => true,
    });
    const releasePresentation = bindBootPresentation({
      mountBootCurtain: () => ({ kind: "boot-curtain" }),
      mountEnteringBootCurtain: () => ({ kind: "boot-curtain" }),
      dismissBootCurtain() {},
      setBootCurtainReadout() {},
    });
    try {
      // No application/window owner is installed. This is the real modal constructor
      // failure, after the real toolkit has loaded and constructed the mobile login body.
      const curtain = mountBootCurtain();
      const failure = await showLogin({ required: true, curtain }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(Error);
      expect(failure).toMatchObject({ message: "Desktop UI has not been initialized" });
    } finally {
      releasePresentation();
      releaseMobile();
    }
  });
} else {
  test("boot propagates login panel setup failures on mobile", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, PC_BOOT_PANEL_FAILURE: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [status, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect({ status, output: stdout + stderr }).toMatchObject({ status: 0 });
    expect(stdout + stderr).toContain("1 pass");
  });
}
