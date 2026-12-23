// The desktop's word on updates: a tray icon while any wait, and a notice
// once something must start again for one to be in use.
import { signatureRefused } from "../../../sdk/platform/native/linux/pacman.ts";
import { errorText } from "../../../sdk/std/errors.ts";
import type {
  SystemUpdatesHost,
  SystemUpdatesState,
} from "../../../sdk/platform/system-updates.ts";
import { notify } from "../../../sdk/system/notify.ts";
import { add, onClick, remove, update } from "../../../sdk/system/tray.ts";

const UPDATES = "system-updates";
const RESTART = "Restart Yore to finish";

/** The icon for `state`; null for none. */
export function updatesLook({
  waiting,
  run,
  checkError,
}: Pick<SystemUpdatesState, "waiting" | "run" | "checkError">): {
  label: string;
  attention: boolean;
} | null {
  if (run?.outcome === null)
    return run.question
      ? {
          label: `The ${run.kind === "install" ? "installation" : "update"} needs an answer`,
          attention: true,
        }
      : { label: run.kind === "install" ? "Installing…" : "Updating…", attention: false };
  // No server that is back tomorrow: it stays so until somebody looks at it.
  if (signatureRefused(checkError)) return { label: "Updates have stopped", attention: true };
  const count = waiting.length;
  if (!count) return null;
  return {
    label: `${String(count)} ${count === 1 ? "update waits" : "updates wait"}`,
    attention: false,
  };
}

export function showUpdates(host: SystemUpdatesHost, open: () => void): () => void {
  let shown = false;
  /** What the user was told must start again. */
  let told: SystemUpdatesState["restart"] = "none";
  const show = () => {
    const state = host.read();
    const look = updatesLook(state);
    if (!look) {
      if (shown) remove(UPDATES);
      shown = false;
    } else if (shown) update(UPDATES, look);
    else {
      add({ id: UPDATES, icon: "px-download", ...look });
      onClick(UPDATES, open);
      shown = true;
    }
    if (state.run?.outcome === null || state.restart === told) return;
    told = state.restart;
    if (told === "desktop")
      notify(
        "The version of Yore that runs was replaced.",
        { title: "Software Update", actions: [RESTART], timeout: 0 },
        (action) => {
          if (action === RESTART)
            host.restartDesktop().catch((error: unknown) => {
              notify(errorText(error), { title: "Software Update" });
            });
        },
      );
    else if (told === "computer")
      notify(
        "The system's kernel was updated. Restart the computer soon: until then, some devices may not work when you plug them in.",
        { title: "Software Update", timeout: 0 },
      );
  };
  const stop = host.subscribe(show);
  show();
  return () => {
    stop();
    if (shown) remove(UPDATES);
  };
}
