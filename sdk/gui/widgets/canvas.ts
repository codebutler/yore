// Retained Canvas widget (#950).

import type { CanvasPrimitive } from "../../platform/renderer/types.ts";
import { effect, type ReadSignal } from "../reactive.ts";
import { RWidget } from "./widget.ts";

export class RCanvas extends RWidget {
  #width = 300;
  #height = 150;
  #pixelated = false;
  #resolution: "fixed" | "device" = "fixed";
  #primitives: readonly CanvasPrimitive[] = [];

  constructor() {
    super("canvas");
    this.#commitScene();
  }

  backing(width: number, height: number): this {
    this.#width = Math.max(1, Math.floor(width));
    this.#height = Math.max(1, Math.floor(height));
    return this.#commitScene();
  }

  setBacking(width: number, height: number): this {
    return this.backing(width, height);
  }

  override pixelated(value = true): this {
    this.#pixelated = value;
    return this.#commitScene();
  }

  resolution(value: "fixed" | "device"): this {
    this.#resolution = value;
    return this.#commitScene();
  }

  scene(primitives: readonly CanvasPrimitive[]): this {
    this.#primitives = primitives;
    return this.#commitScene();
  }

  bindScene(primitives: ReadSignal<readonly CanvasPrimitive[]>): this {
    return this.own(effect(() => this.scene(primitives.get())));
  }

  #commitScene(): this {
    return this.content({
      canvasScene: {
        width: this.#width,
        height: this.#height,
        pixelated: this.#pixelated,
        resolution: this.#resolution,
        primitives: this.#primitives,
      },
    });
  }
}
