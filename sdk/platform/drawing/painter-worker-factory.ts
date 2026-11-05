import { workerService } from "../host-worker.ts";
import type { PainterWorkerRequest, PainterWorkerResponse } from "./painter-worker-protocol.ts";

export type PainterWorkerInput =
  | PainterWorkerRequest
  | {
      readonly type: "painter-worker-init";
      readonly url: string;
    };
export const painterWorkers = workerService<PainterWorkerInput, PainterWorkerResponse>("painter");
