import type { KernelInstance } from "../../../../vendor/unkernel/dist/web.mjs";

export type GpuMessage = { width: number; height: number } & (
  | { gpu: "dirty" }
  | { gpu: "frame"; bitmap: ImageBitmap }
);

export function attachGpu(
  gpu: NonNullable<NonNullable<KernelInstance["gl"]>["gpu"]>,
  port: MessagePort,
  makeCanvas = (width: number, height: number) => new OffscreenCanvas(width, height),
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
  port.onmessage = ({ data }: MessageEvent<{ gpu: "draw" | "skip" }>) => {
    pending = false;
    if (data.gpu === "skip") return;
    const scanout = gpu.scanout;
    if (!scanout) return;
    const { width, height } = scanout;
    if (!canvas || canvas.width !== width || canvas.height !== height)
      canvas = makeCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (ctx && gpu.drawFrame(ctx)) {
      const bitmap = canvas.transferToImageBitmap();
      port.postMessage({ gpu: "frame", width, height, bitmap } satisfies GpuMessage, [bitmap]);
    }
  };
  port.onmessageerror = () => {
    pending = false;
    console.warn("[linux] gpu worker port messageerror");
  };
  gpu.onFrame = changed;
  changed();
  return () => {
    gpu.onFrame = undefined;
    port.close();
  };
}
