import type { UiScheduler } from "../../../platform/ui-environment.ts";
import type { WindowBudgetReading } from "../../../platform/window-budget.ts";

export interface ResponsivenessHooks {
  readonly scheduler: Pick<UiScheduler, "delay">;
  readonly budgetMs: number;
  changed(notResponding: boolean, deferred: boolean): void;
  offer(): void;
}

/** A slow call cannot be preempted. Three consecutive expensive frames defer
 * the next attempt; failed attempts back off to at most one every four seconds.
 * Zero-cost/absent frames are not evidence of recovery. */
export class WindowResponsiveness {
  #stopped = false;
  #enabled = true;
  #state: "responsive" | "deferred" | "retrying" = "responsive";
  #backoff = 250;
  #cancelRetry: (() => void) | null = null;
  #cancelOffer: (() => void) | null = null;
  constructor(readonly hooks: ResponsivenessHooks) {}
  observe(reading: WindowBudgetReading | undefined): void {
    if (this.#stopped || !this.#enabled || !reading || this.#state === "deferred") return;
    if (this.#state === "responsive") {
      if (reading.overBudgetStreak < 3) return;
      this.#cancelOffer = this.hooks.scheduler.delay(5000, () => {
        this.#cancelOffer = null;
        if (!this.#stopped && this.#state !== "responsive") this.hooks.offer();
      });
      this.#defer();
    } else if (reading.lastFrameMs > this.hooks.budgetMs) {
      this.#backoff = Math.min(4000, this.#backoff * 2);
      this.#defer();
    } else if (reading.lastFrameMs > 0) {
      this.#state = "responsive";
      this.#backoff = 250;
      this.#cancelOffer?.();
      this.#cancelOffer = null;
      this.hooks.changed(false, false);
    }
  }
  #defer(): void {
    this.#state = "deferred";
    this.hooks.changed(true, true);
    this.#cancelRetry = this.hooks.scheduler.delay(this.#backoff, () => this.retry());
  }
  retry(): void {
    if (this.#stopped || this.#state === "responsive") return;
    this.#cancelRetry?.();
    this.#cancelRetry = null;
    this.#state = "retrying";
    this.hooks.changed(true, false);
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
    this.#cancelRetry?.();
    this.#cancelOffer?.();
    this.#cancelRetry = this.#cancelOffer = null;
    this.#state = "responsive";
    this.#backoff = 250;
    this.hooks.changed(false, false);
  }
  dispose(): void {
    this.#stopped = true;
    this.#cancelRetry?.();
    this.#cancelOffer?.();
    this.#cancelRetry = this.#cancelOffer = null;
  }
}
