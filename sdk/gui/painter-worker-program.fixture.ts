import { workerCanvas } from "./drawing-worker.ts";
const canvas = workerCanvas();
canvas.onMessage((value) => {
  canvas.post(value);
});
