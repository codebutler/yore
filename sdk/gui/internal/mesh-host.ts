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
export function provideMeshHost(value: MeshHostFactory | null): void {
  factory = value;
}
export function createMeshHost(...args: Parameters<MeshHostFactory>): MeshHost {
  if (!factory) throw new Error("MeshView needs a desktop renderer.");
  return factory(...args);
}
