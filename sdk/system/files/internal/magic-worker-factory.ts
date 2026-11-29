import { workerService } from "../../../platform/host-worker.ts";
import type { MagicRequest, MagicReply } from "./magic-contract.ts";

export const magicWorkers = workerService<MagicRequest, MagicReply>("file magic");
