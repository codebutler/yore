import type { WidgetId } from "../../../platform/renderer/types.ts";
import type { Window } from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/window-system.ts";
import type { UiScheduler } from "../../../platform/ui-environment.ts";
import { windowBudget } from "../../../platform/window-budget.ts";
import { ownWindowWork } from "../../../platform/window-work.ts";
import { storageHost } from "../../../platform/storage-host.ts";
import { effect } from "../../../std/signal.ts";
import { ResponsivenessPrompt } from "./responsiveness-prompt.ts";
import { WindowResponsiveness } from "./responsiveness.ts";

const policies = new Map<WidgetId, WindowResponsiveness>();
let unsubscribeLedger: (() => void) | null = null;
const debugPolicies = new Map<number, WindowResponsiveness>();

/** One exact mounted lifetime. Native rendering can defer its work; DOM can
 * report handler/update cost and show the state, but browser layout and paint
 * cannot be attributed to, or suspended for, one window. */
export function watchWindowResponsiveness(
  win: Window,
  scheduler: Pick<UiScheduler, "delay">,
): () => void {
  const frame = windowSystem(win);
  const id = frame.frameId();
  const work = ownWindowWork(id);
  const ledger = windowBudget();
  let stopped = false;
  const prompt = new ResponsivenessPrompt({
    title: () => win.getTitle(),
    app: () => win.app(),
    visible: () => !stopped && !win.isSuspended(),
    show: async (message, title, buttons, signal) => {
      const { messageDialog } = await import("../../dialog.ts");
      if (signal.aborted) return null;
      return messageDialog(message, { title, buttons, owner: win, modal: false, signal });
    },
    quit: async (app) => (await import("../../apps.ts")).quitApp(app),
    wait: () => {
      policy.wait();
    },
  });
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
        prompt.cancel();
      }
      if (debug) console.info("[windows-notResponding]", { frame: id, notResponding, deferred });
      frame.applyFrameState({ notResponding });
    },
    offer: () => {
      void prompt.offer().catch((error: unknown) => {
        if (!stopped) console.error("[windows-notResponding] prompt failed", error);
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
  policies.set(id, policy);
  unsubscribeLedger ??= ledger.subscribe((sample) => {
    const readings = new Map(sample.windows.map((reading) => [reading.frameId, reading]));
    for (const [frameId, active] of policies)
      active.observe(readings.get(frameId), sample.intervalMs);
  });
  const stopGesture = frame.onFrameEvent((event) => {
    if (event.type === "drag-start" || event.type === "resize-start") policy.setInteractive(true);
    else if (event.type === "drag-end" || event.type === "resize-end") policy.setInteractive(false);
  });
  const stopVisibility = effect(() => {
    if (win.isSuspended()) prompt.cancel();
  });
  return () => {
    if (stopped) return;
    stopped = true;
    debugPolicies.delete(id);
    policies.delete(id);
    if (!policies.size) {
      unsubscribeLedger?.();
      unsubscribeLedger = null;
    }
    stopGesture();
    stopVisibility();
    policy.dispose();
    prompt.cancel();
    work.dispose();
  };
}
