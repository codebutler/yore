import type { UiScheduler } from "../../../platform/ui-environment.ts";
import type { WindowBudgetReading } from "../../../platform/window-budget.ts";

export interface ResponsivenessHooks {
  readonly scheduler: Pick<UiScheduler, "delay">;
  readonly budgetMs: number;
  changed(notResponding: boolean, deferred: boolean): void;
  offer(): void;
}

/** A slow call cannot be preempted. Sustained severe main-thread starvation
 * (at least 1.5 seconds of consecutive >150ms frames) defers the next attempt.
 * Ordinary heavy frames and interactive geometry changes remain responsive.
 * A released retry with no further charged work is healthy, including on DOM
 * hosts which do not publish idle frames. */
export class WindowResponsiveness {
  #stopped = false;
  #enabled = true;
  #state: "responsive" | "deferred" | "retrying" = "responsive";
  #backoff = 250;
  #severeMs = 0;
  #interactive = false;
  #cancelQuiet: (() => void) | null = null;
  #cancelRetry: (() => void) | null = null;
  #cancelOffer: (() => void) | null = null;
  constructor(readonly hooks: ResponsivenessHooks) {}
  observe(reading: WindowBudgetReading | undefined, intervalMs?: number): void {
    if (this.#stopped || !this.#enabled || this.#interactive || this.#state === "deferred") return;
    const cost = reading?.lastFrameMs ?? 0;
    const severe = cost > Math.max(150, this.hooks.budgetMs * 3);
    if (this.#state === "responsive") {
      // DOM may publish no idle frames between separate expensive actions.
      // A quiet gap breaks the sustained burst instead of accumulating forever.
      const continuous = intervalMs === undefined || intervalMs <= cost + 100;
      this.#severeMs = severe ? (continuous ? this.#severeMs + cost : cost) : 0;
      if (this.#severeMs < 1500) return;
      this.#cancelOffer = this.hooks.scheduler.delay(5000, () => {
        this.#cancelOffer = null;
        if (!this.#stopped && this.#state !== "responsive") this.hooks.offer();
      });
      this.#defer();
    } else if (severe) {
      this.#backoff = Math.min(4000, this.#backoff * 2);
      this.#defer();
    } else this.#recover();
  }
  #recover(): void {
    this.#cancelRetry?.();
    this.#cancelOffer?.();
    this.#cancelQuiet?.();
    this.#cancelRetry = this.#cancelOffer = this.#cancelQuiet = null;
    this.#state = "responsive";
    this.#severeMs = 0;
    this.#backoff = 250;
    this.hooks.changed(false, false);
  }
  setInteractive(interactive: boolean): void {
    this.#interactive = interactive;
    this.#severeMs = 0;
    if (interactive && this.#state !== "responsive") this.#recover();
  }
  #defer(): void {
    this.#cancelQuiet?.();
    this.#cancelQuiet = null;
    this.#state = "deferred";
    this.hooks.changed(true, true);
    this.#cancelRetry = this.hooks.scheduler.delay(this.#backoff, () => {
      this.retry();
    });
  }
  retry(): void {
    if (this.#stopped || this.#state === "responsive") return;
    this.#cancelRetry?.();
    this.#cancelRetry = null;
    this.#state = "retrying";
    this.hooks.changed(true, false);
    this.#cancelQuiet?.();
    this.#cancelQuiet = this.hooks.scheduler.delay(250, () => {
      this.#cancelQuiet = null;
      if (!this.#stopped && this.#state === "retrying") this.#recover();
    });
  }
  wait(): void {
    if (this.#stopped || this.#state === "responsive") return;
    this.#cancelOffer?.();
    this.#cancelOffer = this.hooks.scheduler.delay(5000, () => {
      this.#cancelOffer = null;
      if (!this.#stopped && this.#state !== "responsive") this.hooks.offer();
    });
    this.retry();
  }
  /** Debug A/B control. Enabling starts a fresh detection period. */
  setEnabled(enabled: boolean): void {
    if (this.#stopped || this.#enabled === enabled) return;
    this.#enabled = enabled;
    this.#recover();
  }
  dispose(): void {
    this.#stopped = true;
    this.#cancelQuiet?.();
    this.#cancelQuiet = null;
    this.#cancelRetry?.();
    this.#cancelOffer?.();
    this.#cancelRetry = this.#cancelOffer = null;
  }
}
