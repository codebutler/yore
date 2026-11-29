import type { Dispose, KeyboardBroker } from "../sdk/platform/keyboard.ts";

export interface ScreensaverKeyboardShieldReceipt {
  current(): boolean;
  release(): void;
}

interface ShieldRecord {
  readonly generation: number;
  readonly broker: KeyboardBroker;
  readonly dispose: Dispose;
}

/** Exact retained keyboard shield used across one screensaver guard interval. */
export class ScreensaverKeyboardShield {
  #generation = 0;
  #operation = 0;
  #record: ShieldRecord | null = null;

  acquire(
    broker: KeyboardBroker,
    onInput: () => boolean | undefined,
  ): ScreensaverKeyboardShieldReceipt {
    const operation = ++this.#operation;
    const previous = this.#record;
    this.#record = null;

    if (previous?.broker === broker) {
      const record: ShieldRecord = {
        generation: ++this.#generation,
        broker,
        dispose: previous.dispose,
      };
      this.#record = record;
      return this.#receipt(record);
    }

    const currentRecord = () => this.#record;
    if (previous) previous.dispose();
    if (this.#operation !== operation || currentRecord()) return this.#staleReceipt();

    const dispose = broker("screensaver", () => {
      return onInput();
    });
    if (this.#operation !== operation || currentRecord()) {
      dispose();
      return this.#staleReceipt();
    }

    const record: ShieldRecord = {
      generation: ++this.#generation,
      broker,
      dispose,
    };
    this.#record = record;
    return this.#receipt(record);
  }

  current(broker: KeyboardBroker): boolean {
    return this.#record?.broker === broker;
  }

  release(): void {
    const record = this.#record;
    if (record) this.#release(record);
  }

  #receipt(record: ShieldRecord): ScreensaverKeyboardShieldReceipt {
    return Object.freeze({
      current: () => this.#record === record,
      release: () => {
        this.#release(record);
      },
    });
  }

  #staleReceipt(): ScreensaverKeyboardShieldReceipt {
    return Object.freeze({ current: () => false, release: () => {} });
  }

  #release(record: ShieldRecord): void {
    if (this.#record !== record) return;
    this.#record = null;
    this.#operation++;
    record.dispose();
  }
}
