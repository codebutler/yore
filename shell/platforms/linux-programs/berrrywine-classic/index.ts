// The windows of 16-bit programs: each is one that Yore's engine runs, once the
// gate every emulated program passes let it start (apps/berrrywine/may-start.ts).

import { WINE_DEMOS } from "../../../../apps/berrrywine/catalog.ts";
import { createEngine, demoOptions } from "../../../../apps/berrrywine/engine.ts";
import { getProc, isAppWindowVisible } from "../../../../sdk/system/apps.ts";
import { hideWindowGroup } from "../../../../sdk/system/windows.ts";
import { getAllInstanceWindows } from "../../../../sdk/system/windows/mount.ts";

const APP = "berrrywine-classic";

export function create() {
  const engine = createEngine(APP);
  return {
    show(): void {},
    hide(): void {
      for (const window of getAllInstanceWindows(APP)) hideWindowGroup(window);
    },
    isVisible: () => isAppWindowVisible(APP),
    /** Answers at once: the program asks for itself what there is to ask. */
    openProgram(path: string, demoId?: string): void {
      const demo = WINE_DEMOS.find((it) => it.id === demoId);
      const release = getProc(APP).keepAlive();
      engine.own(engine.openPath(path, demo ? demoOptions(demo) : {}).finally(release));
    },
    onQuit: () => engine.quit(() => {}),
  };
}
