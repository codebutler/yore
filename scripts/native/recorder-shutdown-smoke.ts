// Headless recorder shutdown regression for Buzz's asynchronous sign-off.
// Run with record-desktop.ts --scenario scripts/native/recorder-shutdown-smoke.ts.
// The scenario is imported before the desktop boots, so its mock-network
// opt-in makes auto sign-on deterministic without relay access.
import type { RecorderDriver } from "./record-desktop.ts";

Object.defineProperty(globalThis, "location", {
  configurable: true,
  value: { search: "?mocknet=1" },
});

export default async function (driver: RecorderDriver): Promise<void> {
  const { buzzServiceRefCount } = await import("../../sdk/system/chat-proxy.ts");
  await driver.desktop.owner.runtime.openApp("buzz");
  if (buzzServiceRefCount() !== 1) throw new Error("Buzz did not sign on");

  await driver.wait(150);
  driver.record(false);
  await driver.desktop.dispose();
  // A sign-off already started by YoreNet shutdown used to resume after
  // the window system was gone. Keep the process alive to catch that error.
  await driver.wait(250);
  if (buzzServiceRefCount() !== 0) throw new Error("Buzz service survived shutdown");
}
