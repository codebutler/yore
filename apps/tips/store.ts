// Tips store — Startup-folder persistence backing the "Show Tips on StartUp"
// checkbox. DOM-free (VFS only): headless-importable per the bun-test rule.
// See .claude/rules/gui-apps.md "Views are UI-only".

import { list, write, remove } from "../../sdk/system/files.ts";

const STARTUP_DIR = "/Home/Library/Startup";
const STARTUP_NAME = "Tips";
const STARTUP_PATH = STARTUP_DIR + "/" + STARTUP_NAME;
const STARTUP_TARGET = "tips:startup";

// True when the Startup alias exists. We list the parent rather than stat
// the path: the boot orchestrator (shell/startup.js) decides what auto-launches
// by listing this folder, so listing is the authoritative "will Tips open at
// startup" check — it mirrors boot behavior exactly.
export async function isStartupEnabled(): Promise<boolean> {
  try {
    const items = (await list(STARTUP_DIR)) as Array<{ name: string }>;
    return items.some((it: { name: string }) => it.name === STARTUP_NAME);
  } catch {
    return false;
  }
}

export async function setStartupEnabled(on: boolean): Promise<void> {
  if (on) {
    await write(STARTUP_PATH, {
      type: "shortcut",
      target: STARTUP_TARGET,
      icon: { base: "px-lightbulb" },
    });
  } else {
    try {
      await remove(STARTUP_PATH);
    } catch (err) {
      const code = typeof err === "object" && err !== null && "code" in err ? err.code : undefined;
      if (code !== "ENOENT") throw err;
    }
  }
}
