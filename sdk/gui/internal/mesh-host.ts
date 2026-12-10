// The desktop installs the platform worker host; the widget remains host-independent.
import type { CanvasWorkerTransfer } from "../../platform/renderer/canvas-values-contract.ts";
import type { MeshScene } from "../../platform/renderer/mesh-contract.ts";
export interface MeshHost {
  update(scene: MeshScene): void;
  resize(width: number, height: number, dpr: number): void;
  frameDue(): void;
  run(running: boolean): void;
  dispose(): void | Promise<void>;
}

export type MeshHostFactory = (
  transfer: CanvasWorkerTransfer,
  scene: MeshScene,
  width: number,
  height: number,
  dpr: number,
  committed: () => void,
  failed: (message: string) => void,
  retire: (completion: Promise<void>) => void,
) => MeshHost;
let factory: MeshHostFactory | null = null;
/** The concrete desktop owns the binding until its renderer has shut down. */
export function bindMeshHost(value: MeshHostFactory): () => void {
  if (factory) throw new Error("Mesh host already bound");
  factory = value;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (factory === value) factory = null;
  };
}
/** Whether this host has bound a mesh-host factory. */
export function hasMeshHost(): boolean {
  return factory !== null;
}

export function createMeshHost(...args: Parameters<MeshHostFactory>): MeshHost {
  if (!factory) throw new Error("MeshView needs a desktop renderer.");
  return factory(...args);
}
