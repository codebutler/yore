import { workerService } from "../../../../platform/host-worker.ts";
import type { MainMessage, WorkerMessage } from "../../../../gui/internal/app-worker-protocol.ts";

export const appWorkers = workerService<MainMessage, WorkerMessage>("app");
