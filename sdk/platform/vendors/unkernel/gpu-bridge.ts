import type { KernelInstance } from "../../../../vendor/unkernel/dist/web.mjs";

export type GpuMessage = { width: number; height: number } & (
  | { gpu: "dirty" }
  | { gpu: "frame"; bitmap: ImageBitmap }
);

export function attachGpu(
  gpu: NonNullable<NonNullable<KernelInstance["gl"]>["gpu"]>,
  port: MessagePort,
) {
  let pending = false;
  let canvas: OffscreenCanvas | undefined;
  function changed() {
    const scanout = gpu.scanout;
    if (pending || !scanout?.seq) return;
    pending = true;
    port.postMessage({
      gpu: "dirty",
      width: scanout.width,
      height: scanout.height,
    } satisfies GpuMessage);
  }
  port.onmessage = () => {
    pending = false;
    const scanout = gpu.scanout;
    if (!scanout) return;
    const { width, height } = scanout;
    if (!canvas || canvas.width !== width || canvas.height !== height)
      canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (ctx && gpu.drawFrame(ctx)) {
      const bitmap = canvas.transferToImageBitmap();
      port.postMessage({ gpu: "frame", width, height, bitmap } satisfies GpuMessage, [bitmap]);
    }
  };
  gpu.onFrame = changed;
  changed();
  return () => {
    gpu.onFrame = undefined;
    port.close();
  };
}
