import { workerService } from "../../../platform/host-worker.ts";
import type { TransferZipRequest, TransferZipReply } from "./transfer-zip-contract.ts";

export const transferZipWorkers = workerService<TransferZipRequest, TransferZipReply>(
  "transfer ZIP",
);
