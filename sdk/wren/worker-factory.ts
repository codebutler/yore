import { workerService } from "../platform/host-worker.ts";
import type { Request, Response } from "./worker-protocol.ts";

export const wrenWorkers = workerService<Request, Response>("Wren VM");
