import { requiredItem } from "../std/array.ts";

/** Preserve even a press and release that arrive between cartridge ticks. */
export class Wasm4InputLatch {
  readonly #held = [0, 0, 0, 0];
  readonly #pressed = [0, 0, 0, 0];
  #buttons = 0;
  #pressedButtons = 0;
  #x = 32767;
  #y = 32767;

  update(gamepads: readonly number[], x: number, y: number, buttons: number): void {
    for (let index = 0; index < 4; index++) {
      const next = gamepads[index] ?? 0;
      this.#pressed[index] = (this.#pressed[index] ?? 0) | (next & ~(this.#held[index] ?? 0));
      this.#held[index] = next;
    }
    this.#pressedButtons |= buttons & ~this.#buttons;
    this.#buttons = buttons;
    this.#x = x;
    this.#y = y;
  }

  sample(): { gamepads: number[]; x: number; y: number; buttons: number } {
    const gamepads = this.#held.map((value, index) => value | requiredItem(this.#pressed, index));
    const buttons = this.#buttons | this.#pressedButtons;
    this.#pressed.fill(0);
    this.#pressedButtons = 0;
    return { gamepads, x: this.#x, y: this.#y, buttons };
  }
}
