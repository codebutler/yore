import type { Window } from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/window-system.ts";
import type { UiScheduler } from "../../../platform/ui-environment.ts";
import { windowBudget } from "../../../platform/window-budget.ts";
import { ownWindowWork } from "../../../platform/window-work.ts";
import { storageHost } from "../../../platform/storage-host.ts";
import { WindowResponsiveness } from "./responsiveness.ts";

const debugPolicies = new Map<number, WindowResponsiveness>();

/** One exact mounted lifetime. Native rendering can defer its work; DOM can
 * report handler/update cost and show the state, but browser layout and paint
 * cannot be attributed to, or suspended for, one window. */
export function watchWindowResponsiveness(win: Window, scheduler: UiScheduler): () => void {
  const frame = windowSystem(win);
  const id = frame.frameId();
  const work = ownWindowWork(id);
  const ledger = windowBudget();
  let stopped = false;
  let prompt: AbortController | null = null;
  let debug = false;
  try {
    debug = storageHost().local.get("yore.windows.notRespondingDebug") === "1";
  } catch {}
  const policy = new WindowResponsiveness({
    scheduler,
    budgetMs: ledger.budgetMs,
    changed: (notResponding, deferred) => {
      if (stopped || !frame.frameMounted()) return;
      work.set(deferred);
      if (!notResponding) {
        prompt?.abort();
        prompt = null;
      }
      if (debug) console.info("[windows-notResponding]", { frame: id, notResponding, deferred });
      frame.applyFrameState({ notResponding });
    },
    offer: () => {
      if (stopped || prompt) return;
      const controller = new AbortController();
      prompt = controller;
      void import("../../dialog.ts")
        .then(async ({ messageDialog }) => {
          if (stopped || controller.signal.aborted) return;
          const answer = await messageDialog(
            "This app is taking too long to respond. Keep waiting or quit the app?",
            {
              title: "Not Responding",
              buttons: win.app() ? ["Wait", "Quit App"] : ["Wait"],
              modal: false,
              signal: controller.signal,
            },
          );
          if (stopped || controller.signal.aborted) return;
          prompt = null;
          if (answer === "Quit App") {
            const app = win.app();
            if (app) await (await import("../../apps.ts")).quitApp(app);
          } else policy.wait();
        })
        .catch((error: unknown) => {
          if (!stopped && !controller.signal.aborted)
            console.error("[windows-notResponding] prompt failed", error);
          if (prompt === controller) prompt = null;
        });
    },
  });
  if (debug) {
    debugPolicies.set(id, policy);
    (globalThis as { yoreWindowResponsiveness?: unknown }).yoreWindowResponsiveness = {
      frames: () => [...debugPolicies.keys()],
      enabled: (frameId: number, on: boolean) => debugPolicies.get(frameId)?.setEnabled(on),
    };
  }
  const unsubscribe = ledger.subscribe((sample) =>
    policy.observe(sample.windows.find((reading) => reading.frameId === id)),
  );
  return () => {
    if (stopped) return;
    stopped = true;
    debugPolicies.delete(id);
    unsubscribe();
    policy.dispose();
    prompt?.abort();
    work.dispose();
  };
}
