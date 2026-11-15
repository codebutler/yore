import { appWorkers } from "../sdk/system/apps/internal/worker/app-worker-factory.ts";
import type { MainMessage, WorkerMessage } from "../sdk/gui/internal/app-worker-protocol.ts";
import { transferZipWorkers } from "../sdk/system/files/internal/transfer-zip-worker-factory.ts";
import type {
  TransferZipRequest,
  TransferZipReply,
} from "../sdk/system/files/internal/transfer-zip-contract.ts";
import { synthesisWorkers } from "../sdk/system/speech/internal/synthesis-worker-factory.ts";
import type {
  SynthesisRequest,
  SynthesisReply,
} from "../sdk/system/speech/internal/synthesis-contract.ts";
import { magicWorkers } from "../sdk/system/files/internal/magic-worker-factory.ts";
import type { MagicRequest, MagicReply } from "../sdk/system/files/internal/magic-contract.ts";
import {
  bindEditorWorkerFactories,
  hasEditorWorkerFactories,
  type EditorWorkerProtocols,
} from "../sdk/gui/internal/editor-worker-factories.ts";
/** Closed desktop worker catalog. Service modules own protocols; only this
 * composition layer combines them. Host factories keep worker URLs literal. */
import type { WorkerFactory } from "../sdk/platform/host-worker.ts";
import { wrenWorkers } from "../sdk/wren/worker-factory.ts";
import type { Request, Response } from "../sdk/wren/worker-protocol.ts";
import {
  painterWorkers,
  type PainterWorkerInput,
} from "../sdk/platform/drawing/painter-worker-factory.ts";
import type { PainterWorkerResponse } from "../sdk/platform/drawing/painter-worker-protocol.ts";

export interface DesktopWorkerProtocols extends EditorWorkerProtocols {
  readonly app: { readonly input: MainMessage; readonly output: WorkerMessage };
  readonly transferZip: { readonly input: TransferZipRequest; readonly output: TransferZipReply };
  readonly synthesis: { readonly input: SynthesisRequest; readonly output: SynthesisReply };
  readonly magic: { readonly input: MagicRequest; readonly output: MagicReply };
  readonly wren: { readonly input: Request; readonly output: Response };
  readonly painter: { readonly input: PainterWorkerInput; readonly output: PainterWorkerResponse };
}
export type DesktopWorkerFactories = {
  readonly [Id in keyof DesktopWorkerProtocols]: WorkerFactory<
    DesktopWorkerProtocols[Id]["input"],
    DesktopWorkerProtocols[Id]["output"]
  >;
};

export function bindDesktopWorkerFactories(factories: DesktopWorkerFactories): () => Promise<void> {
  const releaseWren = wrenWorkers.bind(factories.wren);
  let releasePainter: () => Promise<void>;
  try {
    releasePainter = painterWorkers.bind(factories.painter);
  } catch (error) {
    void releaseWren();
    throw error;
  }
  let releaseEditors: () => Promise<void>;
  try {
    releaseEditors = bindEditorWorkerFactories(factories);
  } catch (error) {
    void Promise.allSettled([releaseWren(), releasePainter()]);
    throw error;
  }
  let releaseMagic: () => Promise<void>;
  try {
    releaseMagic = magicWorkers.bind(factories.magic);
  } catch (error) {
    void Promise.allSettled([releaseWren(), releasePainter(), releaseEditors()]);
    throw error;
  }
  let releaseSynthesis: () => Promise<void>;
  try {
    releaseSynthesis = synthesisWorkers.bind(factories.synthesis);
  } catch (error) {
    void Promise.allSettled([releaseWren(), releasePainter(), releaseEditors(), releaseMagic()]);
    throw error;
  }
  let releaseTransferZip: () => Promise<void>;
  try {
    releaseTransferZip = transferZipWorkers.bind(factories.transferZip);
  } catch (error) {
    void Promise.allSettled([
      releaseWren(),
      releasePainter(),
      releaseEditors(),
      releaseMagic(),
      releaseSynthesis(),
    ]);
    throw error;
  }
  let releaseApp: () => Promise<void>;
  try {
    releaseApp = appWorkers.bind(factories.app);
  } catch (error) {
    void Promise.allSettled([
      releaseWren(),
      releasePainter(),
      releaseEditors(),
      releaseMagic(),
      releaseSynthesis(),
      releaseTransferZip(),
    ]);
    throw error;
  }
  return async () => {
    const results = await Promise.allSettled([
      releaseWren(),
      releasePainter(),
      releaseEditors(),
      releaseMagic(),
      releaseSynthesis(),
      releaseTransferZip(),
      releaseApp(),
    ]);
    const failures = results.filter((result) => result.status === "rejected");
    if (failures.length)
      throw new AggregateError(
        failures.map((result) => result.reason as unknown),
        "Worker host teardown failed",
      );
  };
}

/** A preloaded test host owns its bindings for the whole realm. */
export function hasDesktopWorkerFactories(): boolean {
  return (
    appWorkers.bound() &&
    wrenWorkers.bound() &&
    painterWorkers.bound() &&
    hasEditorWorkerFactories() &&
    magicWorkers.bound() &&
    synthesisWorkers.bound() &&
    transferZipWorkers.bound()
  );
}
