import { workerService } from "../host-worker.ts";
import type { TerminalInput, TerminalOutput } from "./grid.ts";

export const terminalWorkerService = workerService<
  { readonly serial: number; readonly input: TerminalInput },
  TerminalOutput
>("terminal");
