// The models of an Ollama that runs on this computer, over its own interface
// on the loopback. It loads and ends them as it sees fit; Yore neither starts
// it nor fetches models for it.
import type {
  LanguageModelInfo,
  LanguageModelRequest,
  OpenLanguageModel,
} from "../../../language-models.ts";
import { withoutThoughts } from "../../../language-model-text.ts";
import { askDirectly } from "../direct-http.ts";

export const OLLAMA_ID = "ollama:";
/** How long it may take to say what it has: it is asked whether it runs. */
const ANSWER_MS = 1500;
/** How long it keeps a model in memory after an answer. */
const KEEP = "10m";

/** Where the Ollama of this computer listens; null when `OLLAMA_HOST` names
 *  another computer, whose user this is not. */
export function ollamaAddress(host: string | undefined): string | null {
  const said = host?.trim();
  if (!said) return "http://127.0.0.1:11434";
  let url: URL;
  try {
    url = new URL(said.includes("://") ? said : `http://${said}`);
  } catch {
    return null;
  }
  // The server is told by the same name to listen everywhere.
  const here = ["localhost", "127.0.0.1", "0.0.0.0", "[::]", "[::1]"];
  if (url.protocol !== "http:" || !here.includes(url.hostname)) return null;
  const name = url.hostname === "[::1]" ? "[::1]" : "127.0.0.1";
  return `http://${name}:${url.port || (said.includes("://") ? "80" : "11434")}`;
}

const jsonIn = (bytes: Uint8Array): unknown => {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
};
type Json = Readonly<Record<string, unknown>>;
const isJson = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

export function createOllama(address: string) {
  // What a model can do does not change; a new one of the name has another digest.
  const talks = new Map<string, Promise<boolean>>();
  let had = new Set<string>();
  let runs = false;

  async function call(path: string, body?: object, signal?: AbortSignal): Promise<Json> {
    const response = await askDirectly(`${address}${path}`, {
      ...(signal ? { signal } : {}),
      ...(body
        ? {
            method: "POST" as const,
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }
        : {}),
    });
    const said = jsonIn(response.bytes);
    if (!response.ok || !isJson(said))
      throw new Error(
        (isJson(said) && text(said["error"])) || `Ollama answered ${String(response.status)}`,
      );
    return said;
  }

  /** Whether a model answers in words, not in vectors for a search. */
  function converses(name: string, digest: string): Promise<boolean> {
    const known = `${name}@${digest}`;
    let asked = talks.get(known);
    if (!asked) {
      asked = call("/api/show", { model: name }, AbortSignal.timeout(ANSWER_MS)).then((about) => {
        const can = about["capabilities"];
        // Releases that do not say it yet have few that cannot.
        return Array.isArray(can) ? can.includes("completion") : true;
      });
      asked.catch(() => talks.delete(known));
      talks.set(known, asked);
    }
    return asked;
  }

  async function list(): Promise<LanguageModelInfo[]> {
    let models: readonly unknown[];
    try {
      models = listOf(
        (await call("/api/tags", undefined, AbortSignal.timeout(ANSWER_MS)))["models"],
      );
      runs = true;
    } catch {
      runs = false;
      return [];
    }
    const found = await Promise.all(
      models.filter(isJson).map(async (model): Promise<LanguageModelInfo | null> => {
        const name = text(model["name"]);
        // One that Ollama passes on to a server of its maker's does not run here.
        if (!name || model["remote_host"] || model["remote_model"]) return null;
        if (!(await converses(name, text(model["digest"])).catch(() => false))) return null;
        return {
          id: `${OLLAMA_ID}${name}`,
          label: name.replace(/:latest$/, ""),
          note: "Ollama",
          ...(typeof model["size"] === "number" ? { bytes: model["size"] } : {}),
        };
      }),
    );
    const listed = found.filter((model) => model !== null);
    had = new Set(listed.map((model) => model.id));
    return listed;
  }

  return {
    list,
    missing(id: string): string | null {
      if (!id.startsWith(OLLAMA_ID) || had.has(id)) return null;
      const name = id.slice(OLLAMA_ID.length);
      return runs
        ? `Ollama no longer has ${name}`
        : `Ollama is not running, and ${name} is its model`;
    },
    async open(id: string, contextTokens: number): Promise<OpenLanguageModel> {
      const model = id.slice(OLLAMA_ID.length);
      const options = { num_ctx: contextTokens };
      // Asked nothing, it only loads the model.
      await call("/api/chat", { model, messages: [], options, keep_alive: KEEP, stream: false });
      return {
        async ask({ messages, schema }: LanguageModelRequest, signal?: AbortSignal) {
          const said = await call(
            "/api/chat",
            {
              model,
              messages,
              options,
              keep_alive: KEEP,
              stream: false,
              think: false,
              ...(schema ? { format: schema } : {}),
            },
            signal,
          );
          const message = said["message"];
          return withoutThoughts(isJson(message) ? text(message["content"]) : "");
        },
        // It may answer another program too: it ends the model itself.
        close: () => Promise.resolve(),
      };
    },
  };
}
