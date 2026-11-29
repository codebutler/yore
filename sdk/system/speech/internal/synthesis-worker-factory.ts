import { workerService } from "../../../platform/host-worker.ts";
import type { SynthesisRequest, SynthesisReply } from "./synthesis-contract.ts";

export const synthesisWorkers = workerService<SynthesisRequest, SynthesisReply>("speech synthesis");
