// Native recorder scenario for an already installed Linux disc. It observes
// the console session used by the visible Terminal window, so a painted window
// without a guest shell does not pass the smoke check.
//
// Run with record-desktop.ts --scenario scripts/native/linux-boot-smoke.ts
// --paused --profile <installed-native-profile> (see docs/native-desktop-manual.md).
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { RecorderDriver } from "./record-desktop.ts";

type GuestSession = {
  onData(cb: (bytes: Uint8Array) => void): () => void;
};

const BOOT_TIMEOUT_MS = 180_000;
const SCREENSHOT =
  process.env.YORE_LINUX_SMOKE_SHOT ?? join(tmpdir(), "yore-native-linux-boot-smoke.png");

function printable(text: string): string {
  const escape = String.fromCharCode(27);
  return text.replace(new RegExp(`${escape}\\[[0-9;]*m`, "g"), "").replaceAll("\r", "");
}

export default async function smoke(driver: RecorderDriver): Promise<void> {
  const apps = await import("../../sdk/system/apps.ts");
  const linux = (await apps.loadAppModule("linux")) as {
    show?: () => Promise<void>;
    openConsole?: () => Promise<GuestSession>;
  };
  if (!linux.show || !linux.openConsole) throw new Error("Linux app has no console launcher");

  // Observe the real session that Terminal opens. A second hvc may have a
  // different getty state, so checking it would not prove that the visible
  // Terminal reached a prompt.
  const openConsole = linux.openConsole;
  let consoleOutput = "";
  linux.openConsole = async () => {
    const session = await openConsole();
    session.onData((bytes) => {
      consoleOutput += new TextDecoder().decode(bytes);
      if (consoleOutput.length > 32_768) consoleOutput = consoleOutput.slice(-32_768);
    });
    return session;
  };

  try {
    await linux.show();
    await driver.until("a Terminal window", () => apps.appWindows("terminal").length > 0, 30_000);
    await driver.until(
      "the Linux shell prompt",
      () => /root@[^:\n]+:[^\n]*# /.test(printable(consoleOutput)),
      BOOT_TIMEOUT_MS,
    );
    console.log("[linux-boot-smoke] Terminal reached the guest shell prompt");
  } catch (error) {
    const last = printable(consoleOutput).trim().split("\n").at(-1) ?? "(no guest console output)";
    throw new Error(`Native Linux boot did not reach a prompt; last guest line: ${last}`, {
      cause: error,
    });
  } finally {
    await driver.screenshot(SCREENSHOT);
    console.log(`[linux-boot-smoke] screenshot: ${SCREENSHOT}`);
    linux.openConsole = openConsole;
  }
}
