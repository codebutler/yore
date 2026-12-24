// The browser's engine for language models: WebLLM, on WebGPU.
import type { ChatCompletionRequestNonStreaming } from "@mlc-ai/web-llm";
import { withoutThoughts } from "../../language-model-text.ts";
import type { LanguageModelHost, LanguageModelRequest } from "../../language-models.ts";
import { onUnhandledRejection } from "../../lifecycle.ts";
import { isMobileUserAgent } from "../../system-info.ts";
import { getRawEngine, loadModel, modelUnavailableReason, unload } from "./engine.ts";
import { MODELS, defaultModelId } from "./models.ts";

/** What of the engine an answer takes. */
export interface AnsweringEngine {
  readonly chat: {
    readonly completions: {
      create(request: ChatCompletionRequestNonStreaming): Promise<{
        readonly choices: readonly { readonly message: { readonly content: string | null } }[];
      }>;
    };
  };
  interruptGenerate(): unknown;
}

export async function askWebLlm(
  engine: AnsweringEngine,
  modelId: string,
  { messages, schema }: LanguageModelRequest,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const interrupt = () => void engine.interruptGenerate();
  signal?.addEventListener("abort", interrupt);
  try {
    const answer = await engine.chat.completions.create({
      messages: messages.map(({ role, content }) => ({ role, content })),
      // WebLLM's grammar compiler takes the schema as a JSON *string*, not an
      // object (one throws "Cannot pass non-string to std::string").
      ...(schema
        ? { response_format: { type: "json_object" as const, schema: JSON.stringify(schema) } }
        : {}),
      ...(modelId.startsWith("Qwen3") ? { extra_body: { enable_thinking: false } } : {}),
    });
    signal?.throwIfAborted();
    return withoutThoughts(answer.choices[0]?.message.content ?? "");
  } finally {
    signal?.removeEventListener("abort", interrupt);
  }
}

/** What fails in the engine's worker is not always told to who asked: it
 *  shows as a rejection nobody took. */
function orRejected<T>(work: Promise<T>): Promise<T> {
  let stop = () => {};
  const failed = new Promise<never>((_, reject) => {
    stop = onUnhandledRejection((reason) => {
      reject(
        reason instanceof Error
          ? reason
          : new Error(typeof reason === "string" ? reason : "the engine failed"),
      );
    });
  });
  return Promise.race([work, failed]).finally(() => {
    stop();
  });
}

const GB = 1024;

export const webLlmHost: LanguageModelHost = {
  unavailable: modelUnavailableReason,
  list: () =>
    Promise.resolve({
      models: MODELS.map((model) => ({
        id: model.id,
        label: model.label,
        bytes: model.sizeMb * 1024 * 1024,
        package: model.pkgId,
        ...(model.vramMb && model.vramMb >= 4000
          ? { note: `needs ~${(model.vramMb / GB).toFixed(1)} GB GPU` }
          : {}),
      })),
      preferred: defaultModelId(isMobileUserAgent()),
    }),
  missing: () => null,
  async open(id, { contextTokens, onProgress } = {}) {
    const context = contextTokens ? { contextWindowSize: contextTokens } : {};
    await loadModel(id, (report) => onProgress?.(report.progress), context).catch(
      (error: unknown) => {
        // It says what of WebGPU it is missing, or not that it is WebGPU's.
        const said = error instanceof Error ? error.message : String(error);
        throw /webgpu/i.test(said) ? error : new Error(`${said} (WebGPU is required)`);
      },
    );
    const engine = getRawEngine();
    if (!engine) throw new Error("the model was unloaded while it was loading");
    return {
      ask: (request, signal) =>
        orRejected(askWebLlm(engine as AnsweringEngine, id, request, signal)),
      close: () => unload(),
    };
  },
};
