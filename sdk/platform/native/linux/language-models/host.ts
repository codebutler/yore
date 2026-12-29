// The language models of a Linux computer: those Yore runs itself, with a
// server it starts for them and ends when they are not used, and those of an
// Ollama that runs beside it.
import type {
  LanguageModelHost,
  LanguageModelInfo,
  LanguageModelOptions,
  OpenLanguageModel,
} from "../../../language-models.ts";
import { GGUF_MODELS, LARGER_DEFAULT, SMALL_DEFAULT, type GgufModel } from "./catalog.ts";
import { memoryFor, noRoomNow, tooLarge, wantsLargerDefault, type Computer } from "./memory.ts";
import { OLLAMA_ID } from "./ollama.ts";
import type { ModelServer, ModelServerOptions } from "./server.ts";

/** How long a model that nobody asks anything stays in memory. */
export const IDLE_MS = 10 * 60_000;
/** How far a model looks back when it is not told. */
const CONTEXT_TOKENS = 4096;
/** The most a program here asks for: what a model must have room for to be
 *  offered. */
const LARGEST_CONTEXT_TOKENS = 8192;

export interface LinuxLanguageModels {
  readonly computer: () => Computer;
  /** Where the installed file of a model is. */
  readonly fileOf: (model: GgufModel) => string;
  readonly start: (
    options: Pick<
      ModelServerOptions,
      "model" | "label" | "contextTokens" | "memoryBytes" | "onEnd"
    >,
  ) => Promise<ModelServer>;
  readonly ollama: {
    list(): Promise<LanguageModelInfo[]>;
    missing(id: string): string | null;
    open(id: string, contextTokens: number): Promise<OpenLanguageModel>;
  } | null;
  /** Why this computer cannot shut a model in, which is a stranger's file; null
   *  when it can. */
  readonly notShutIn: () => Promise<string | null>;
  readonly idleMs?: number;
}

export function linuxLanguageModels(deps: LinuxLanguageModels): LanguageModelHost {
  const { computer, ollama, idleMs = IDLE_MS } = deps;
  let open: OpenLanguageModel | null = null;

  async function openOwn(
    model: GgufModel,
    { contextTokens = CONTEXT_TOKENS, onEnd }: LanguageModelOptions,
  ): Promise<OpenLanguageModel> {
    const needed = memoryFor(model, contextTokens);
    const now = computer();
    const reason = (await deps.notShutIn()) ?? tooLarge(needed, now) ?? noRoomNow(needed, now);
    if (reason) throw new Error(reason);
    let idle: ReturnType<typeof setTimeout> | undefined;
    let asking = 0;
    let over = false;
    const end = () => {
      over = true;
      clearTimeout(idle);
    };
    const server = await deps.start({
      model: deps.fileOf(model),
      label: model.label,
      contextTokens,
      // What was reckoned is a little less than what some releases take.
      memoryBytes: Math.ceil(needed * 1.25),
      onEnd(message) {
        end();
        onEnd?.({ why: "failed", message });
      },
    });
    const rest = () => {
      clearTimeout(idle);
      if (over) return;
      idle = setTimeout(() => {
        // Whatever it is asked now it finishes first.
        if (asking) {
          rest();
          return;
        }
        end();
        void server.stop();
        onEnd?.({ why: "idle" });
      }, idleMs);
    };
    rest();
    return {
      async ask(request, signal) {
        asking++;
        try {
          return await server.ask(request, signal);
        } finally {
          asking--;
          if (!request.background) rest();
        }
      },
      close() {
        end();
        return server.stop();
      },
    };
  }

  return {
    unavailable: () => null,
    async list() {
      const now = computer();
      const apart = await deps.notShutIn();
      const own = GGUF_MODELS.map((model): LanguageModelInfo => {
        const unavailable = apart ?? tooLarge(memoryFor(model, LARGEST_CONTEXT_TOKENS), now);
        return {
          id: model.id,
          label: model.label,
          bytes: model.bytes,
          package: model.package,
          ...(unavailable ? { unavailable } : {}),
        };
      });
      const others = (await ollama?.list()) ?? [];
      const first = wantsLargerDefault(now) ? LARGER_DEFAULT : SMALL_DEFAULT;
      return { models: [...own, ...others], preferred: apart ? (others[0]?.id ?? first) : first };
    },
    missing: (id) =>
      id.startsWith(OLLAMA_ID) ? (ollama?.missing(id) ?? "Ollama is on another computer") : null,
    async open(id, options = {}) {
      await open?.close();
      open = null;
      const model = GGUF_MODELS.find((each) => each.id === id);
      if (model) open = await openOwn(model, options);
      else if (ollama && id.startsWith(OLLAMA_ID))
        open = await ollama.open(id, options.contextTokens ?? CONTEXT_TOKENS);
      else throw new Error(`there is no model ${id}`);
      return open;
    },
  };
}
