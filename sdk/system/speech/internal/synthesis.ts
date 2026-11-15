import type { OwnedHostWorker } from "../../../platform/host-worker.ts";
import { hostWorkerEvents } from "../../../platform/host-worker-events.ts";
import { synthesisWorkers } from "./synthesis-worker-factory.ts";
import type { SpeechSamples, SynthesisRequest, SynthesisReply } from "./synthesis-contract.ts";
export type { SpeechSamples } from "./synthesis-contract.ts";

type SynthesisOwner = OwnedHostWorker<SynthesisRequest, SynthesisReply>;
interface RunningWorker {
  readonly owned: SynthesisOwner;
  removeEvents(): void;
}

/** One lazy synthesis worker per voice. Cancellation retires the exact worker. */
export function createSynthesis(spawn: () => SynthesisOwner = () => synthesisWorkers.create()) {
  let worker: RunningWorker | null = null;
  let engine = "";
  let sequence = 0;
  let disposal: Promise<void> | null = null;
  let pending: {
    id: number;
    resolve(value: SpeechSamples | null): void;
    reject(error: unknown): void;
  } | null = null;
  const retiring = new Set<Promise<void>>();
  const failures: unknown[] = [];
  function retire() {
    const current = worker;
    worker = null;
    if (!current) return;
    current.removeEvents();
    const task = Promise.resolve()
      .then(() => current.owned.dispose())
      .then(
        () => {},
        (error: unknown) => {
          failures.push(error);
        },
      );
    retiring.add(task);
    void task.then(() => retiring.delete(task));
  }
  function cancel() {
    const request = pending;
    pending = null;
    if (request) {
      retire();
      request.resolve(null);
    }
  }
  function getWorker(): SynthesisOwner {
    if (worker) return worker.owned;
    const current: RunningWorker = { owned: spawn(), removeEvents: () => {} };
    worker = current;
    let registrationFailure: unknown;
    try {
      current.removeEvents = hostWorkerEvents(
        current.owned,
        (reply) => {
          if (worker !== current || reply.id !== pending?.id) return;
          const request = pending;
          pending = null;
          if ("error" in reply) {
            retire();
            request.reject(reply.error);
          } else request.resolve(reply.result);
        },
        (error) => {
          if (worker !== current) return;
          registrationFailure = error;
          const request = pending;
          pending = null;
          retire();
          request?.reject(error);
        },
      );
      if (worker !== current) {
        current.removeEvents();
        throw registrationFailure;
      }
    } catch (error) {
      retire();
      throw error;
    }
    return current.owned;
  }
  return {
    cancel,
    render(id: string, text: string): Promise<SpeechSamples | null> {
      if (disposal) return Promise.reject(new Error("Speech synthesis disposed"));
      cancel();
      if (engine !== id) retire();
      engine = id;
      return new Promise((resolve, reject) => {
        const request = { id: ++sequence, resolve, reject };
        pending = request;
        try {
          getWorker().worker.postMessage({ id: request.id, engine, text });
        } catch (error) {
          pending = null;
          retire();
          // Propagate the original acquired failure; wrapping would change error identity.
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors
          reject(error);
        }
      });
    },
    dispose(): Promise<void> {
      if (disposal) return disposal;
      disposal = Promise.resolve().then(async () => {
        await Promise.all(retiring);
        if (failures.length) throw new AggregateError(failures, "Speech worker disposal failed");
      });
      cancel();
      retire();
      return disposal;
    },
  };
}
