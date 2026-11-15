// Native session policy, shared by Bun and scriptc. Host bindings and the
// event pump are supplied by the launcher and outlive this session owner.
import { createDesktopRuntime } from "../../shell/desktop-runtime-composition.ts";
import type { DesktopRuntimeOptions } from "../../shell/desktop-runtime-composition.ts";
import { createRetainedBootPresentation } from "../../shell/boot-curtain.ts";
import { bindBootPresentation } from "../../sdk/platform/boot-presentation.ts";
import { runDesktop } from "../../shell/run-desktop.ts";
import type { RunDesktopOptions } from "../../shell/run-desktop.ts";

export type DesktopHosts = DesktopRuntimeOptions;

export async function createDesktopSession(hosts: DesktopHosts) {
  const owner = await createDesktopRuntime(hosts);
  try {
    const presentation = createRetainedBootPresentation(hosts.environment);
    await owner.ownShell(() => {
      presentation.dispose();
    });
    await owner.ownShell(bindBootPresentation(presentation));
    return {
      owner,
      boot: (options: RunDesktopOptions) => runDesktop(owner, options),
      dispose: () => owner.dispose(),
    };
  } catch (error) {
    try {
      await owner.dispose();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Desktop session construction failed");
    }
    throw error;
  }
}
