import type { WorkerWebGL } from "../../renderer/worker-surface-contract.ts";

/** The small canvas interface a browser-built WebGL guest sees on native.
 * Its dimensions are the source of truth for the ANGLE drawing buffer. */
export class NativeWorkerWebGLCanvas extends EventTarget {
  #width: number;
  #height: number;
  readonly style: Record<string, unknown> & {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): void;
  } = {
    setProperty(name, value) {
      this[name] = value;
    },
    removeProperty(name) {
      // CSS-style properties are an open object namespace, not indexed collection entries.
      // oxlint-disable-next-line typescript/no-dynamic-delete
      delete this[name];
    },
  };
  id = "canvas";

  constructor(private readonly view: WorkerWebGL) {
    super();
    this.#width = view.width;
    this.#height = view.height;
    // Emscripten attaches GLctxObject to gl.canvas. The native GL bridge keeps
    // no canvas itself, so the worker facade supplies that browser link.
    Object.defineProperty(view.gl, "canvas", { value: this, configurable: true });
  }

  get width(): number {
    return this.#width;
  }
  set width(value: number) {
    this.#width = Math.max(0, value | 0);
    this.#resize();
  }
  get height(): number {
    return this.#height;
  }
  set height(value: number) {
    this.#height = Math.max(0, value | 0);
    this.#resize();
  }
  get clientWidth(): number {
    return this.#width;
  }
  get clientHeight(): number {
    return this.#height;
  }

  getContext(kind: string): WebGLRenderingContext | null {
    if (this.view.version === 2) return kind === "webgl2" ? this.view.gl : null;
    return kind === "webgl" || kind === "experimental-webgl" ? this.view.gl : null;
  }

  #resize(): void {
    if (this.#width > 0 && this.#height > 0) this.view.resize(this.#width, this.#height);
  }
}
