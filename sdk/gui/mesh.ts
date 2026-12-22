/**
 * A shaded triangle mesh, rendered off the UI thread. Supply positions and
 * normals as flat xyz lists, and indices as triangle triples. Y is up.
 *
 * @wren-service
 */
import { Widget } from "./internal/widgets/widget.ts";
import { Canvas } from "./internal/widgets/canvas.ts";
import { EmptyState } from "./internal/widgets/empty-state.ts";
import { Window } from "./internal/widgets/window.ts";
import { effect } from "../std/signal.ts";
import { environmentOf } from "./environment.ts";
import { displayScale } from "./internal/display-scale.ts";
import {
  transferCanvasToWorker,
  commitCanvasWorkerFrame,
  onCanvasWorkerFrameDue,
} from "./canvas-surface.ts";
import { createMeshHost, type MeshHost } from "./internal/mesh-host.ts";
import {
  EMPTY_MESH,
  validatePatches,
  validateMesh,
  type MeshScene,
} from "../platform/renderer/mesh-contract.ts";

/** A lit, perspective view of an arbitrary triangle mesh.
 * @wren-control icon=mesh size=320x240 min=40x40
 * @wren-category Pictures
 */
export class MeshView extends Widget {
  #canvas = new Canvas().fill().display("block").opaque().cursor("grab");
  #error = new EmptyState().hidden();
  #host: MeshHost | null = null;
  #hostEpoch = 0;
  #retireHost: ((completion: Promise<void>) => void) | null = null;
  #scene: MeshScene = {
    geometry: EMPTY_MESH,
    color: [0.8, 0.8, 0.8],
    yaw: 0,
    pitch: 0,
    spin: 0,
    distance: 10,
  };

  /** Create an empty mesh view. Drag with the left button to orbit. */
  constructor() {
    super("box");
    this.flexCol().clip().child(this.#canvas).child(this.#error);
    let dragging = false;
    this.fill()
      .display("block")
      .cursor("grab")
      .onPointer((event) => {
        if (event.phase === "down") {
          this.capturePointer(event.pointerId);
          if (event.button !== 0) return;
          dragging = true;
          return { type: "prevent-default" };
        }
        if (event.phase === "move") {
          if (dragging)
            this.orientation(
              this.#scene.yaw + event.movementX * 0.01,
              Math.max(-1.2, Math.min(1.4, this.#scene.pitch + event.movementY * 0.01)),
            );
        } else if (event.phase === "up" || event.phase === "cancel") dragging = false;
        return undefined;
      });
    onCanvasWorkerFrameDue(this.#canvas, () => this.#host?.frameDue());
    this.#canvas.onResize(({ width, height }) =>
      this.#host?.resize(width, height, this.#density()),
    );
    this.own(() => {
      const host = this.#host;
      const retire = this.#retireHost;
      this.#hostEpoch++;
      this.#host = null;
      this.#retireHost = null;
      const completion = host?.dispose();
      if (completion) {
        if (!retire) throw new Error("Mesh host has no retirement owner");
        retire(completion);
      }
    });
    this.afterMount(() => {
      this.#start();
    });
  }

  /** Load a Wavefront OBJ polygon mesh in the render worker. Geometry is centered
   * and fitted to the view; material libraries and textures are not rendered. */
  obj(source: Uint8Array): this {
    if (source.length > 8 * 1024 * 1024) throw new Error("OBJ exceeds 8 MiB");
    this.#scene = {
      ...this.#scene,
      geometry: { obj: new TextDecoder("utf-8", { fatal: true }).decode(source) },
    };
    return this.#commit();
  }

  /** Replace the mesh. Input lists are copied; indices address xyz triples. */
  mesh(positions: readonly number[], normals: readonly number[], indices: readonly number[]): this {
    const geometry = { positions: [...positions], normals: [...normals], indices: [...indices] };
    validateMesh(geometry);
    this.#scene = { ...this.#scene, geometry };
    return this.#commit();
  }

  /** Tessellate bicubic Bezier patches in the render worker. Patch indices
   * are one-based, sixteen per patch; segments must be an integer from 1 to 40. */
  bezierPatches(
    controlPoints: readonly number[],
    patches: readonly number[],
    segments: number,
  ): this {
    const geometry = { controlPoints: [...controlPoints], patches: [...patches], segments };
    validatePatches(geometry);
    this.#scene = { ...this.#scene, geometry };
    return this.#commit();
  }

  /** Material RGB components in the range zero to one. */
  material(red: number, green: number, blue: number): this {
    if (![red, green, blue].every((n) => Number.isFinite(n) && n >= 0 && n <= 1))
      throw new Error("MeshView: material components must be between zero and one");
    this.#scene = { ...this.#scene, color: [red, green, blue] };
    return this.#commit();
  }

  /** Turn around Y and tilt around X, in radians. */
  orientation(yaw: number, pitch: number): this {
    if (![yaw, pitch].every(Number.isFinite)) throw new Error("MeshView: angles must be finite");
    this.#scene = { ...this.#scene, yaw, pitch };
    return this.#commit();
  }

  /** Continuous turntable speed in radians per second; zero stops it. */
  spin(radiansPerSecond: number): this {
    if (!Number.isFinite(radiansPerSecond)) throw new Error("MeshView: spin must be finite");
    this.#scene = { ...this.#scene, spin: radiansPerSecond };
    return this.#commit();
  }

  /** The turntable speed in radians per second (0: still). */
  getSpin(): number {
    return this.#scene.spin;
  }

  /** Distance from the origin. The camera uses a 36-degree field of view. */
  camera(distance: number): this {
    if (!Number.isFinite(distance) || distance <= 1)
      throw new Error("MeshView: camera distance must exceed one");
    this.#scene = { ...this.#scene, distance };
    return this.#commit();
  }

  /** The camera's distance from the origin. */
  getCamera(): number {
    return this.#scene.distance;
  }

  #density(): number {
    return displayScale(this);
  }

  #start(): void {
    try {
      const environment = environmentOf(this);
      const retired = new Set<Promise<void>>();
      const retire = (completion: Promise<void>): void => {
        if (retired.has(completion)) return;
        retired.add(completion);
        environment.retirement.own(completion);
      };
      this.#retireHost = retire;
      const epoch = ++this.#hostEpoch;
      const current = () => epoch === this.#hostEpoch && this.lifecycle === "mounted";
      const { width, height } = this.#canvas.measureLayout();
      const dpr = this.#density();
      const transfer = transferCanvasToWorker(
        this.#canvas,
        Math.max(1, Math.round(width * dpr)),
        Math.max(1, Math.round(height * dpr)),
        // The mesh worker draws in software where the host has no worker
        // WebGL (the iOS desktop; a native desktop without ANGLE).
        { context: "webgl-or-software" },
      );
      this.#host = createMeshHost(
        transfer,
        this.#scene,
        width,
        height,
        dpr,
        () => {
          if (current()) commitCanvasWorkerFrame(this.#canvas);
        },
        (message) => {
          if (current()) this.#error.text(message).hidden(false);
        },
        retire,
      );
      if (!transfer.displayPaced) {
        let parent = this.parent;
        while (parent && !(parent instanceof Window)) parent = parent.parent;
        if (parent instanceof Window) {
          const window = parent;
          this.own(effect(() => this.#host?.run(!window.isSuspended())));
        }
      }
    } catch (error) {
      this.#error.text(String(error)).hidden(false);
    }
  }

  #commit(): this {
    this.#host?.update(this.#scene);
    return this;
  }
}
