// llama.cpp's server as a program of this app's own: it holds one model, and
// answers on a socket in a folder only the user can enter. It ends with the
// app, however that ends, and is shut in: a model is a stranger's file
// (yore-keep). It may take only so much memory.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { withoutThoughts } from "../../../language-model-text.ts";
import type { LanguageModelRequest } from "../../../language-models.ts";
import { privateFolder } from "../../private-folder.ts";
import { scopeArguments, scopeName, systemdRelease } from "../scopes.ts";

const KEEP = "yore-keep";

/** Why a model cannot be shut in on this computer; null when it can. */
export function notShutIn(lib: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(join(lib, KEEP), ["--can-shut-in"], { timeout: 5000 }, (error) => {
      resolve(
        error &&
          "this computer’s Linux cannot keep a model apart from your files (it has no Landlock)",
      );
    });
  });
}

export interface ModelServerOptions {
  /** Yore's own libraries: `yore-keep`, and the server in `llama`. */
  readonly lib: string;
  /** The user's runtime folder ($XDG_RUNTIME_DIR). */
  readonly runtime: string;
  readonly model: string;
  readonly label: string;
  readonly contextTokens: number;
  /** What it may take before the kernel ends it. */
  readonly memoryBytes: number;
  /** It ended though nobody stopped it. */
  readonly onEnd: (message: string) => void;
}

export interface ModelServer {
  readonly pid: number | undefined;
  ask(request: LanguageModelRequest, signal?: AbortSignal): Promise<string>;
  /** Ends it; resolves once it is gone. */
  stop(): Promise<void>;
}

/** The longest answer, in tokens: a small model may never come to an end. */
const ANSWER_TOKENS = 1024;
/** How much of what it says is kept, to say why it failed. */
const KEPT_WORDS = 4096;
/** The largest model from the slowest disk is there by then. */
const START_MS = 5 * 60_000;

/** What the server is started with. */
export function serverArguments(options: {
  readonly socket: string;
  readonly model: string;
  readonly contextTokens: number;
  readonly cores: number;
}): string[] {
  const { socket, model, contextTokens, cores } = options;
  // A computer with few of them keeps one for everything else.
  const threads = cores <= 4 ? Math.max(1, cores - 1) : null;
  return [
    ["--host", socket],
    ["--model", model],
    // One conversation at a time, which it looks back on without reading it
    // anew, and none kept besides (it would take up to 8 GB for that).
    ["--ctx-size", String(contextTokens)],
    ["--parallel", "1", "--cache-ram", "0", "--ctx-checkpoints", "2"],
    // Kept at 8 bits, the conversation takes half of what it would.
    ["--cache-type-k", "q8_0", "--cache-type-v", "q8_0", "--flash-attn", "on"],
    ["--predict", String(ANSWER_TOKENS)],
    threads ? ["--threads", String(threads)] : [],
    ["--threads-http", "2"],
    // Answers only: no page, nothing fetched, nothing about it told.
    ["--reasoning", "off", "--offline", "--no-ui", "--no-slots", "--no-warmup"],
    ["--fit", "off", "--log-colors", "off"],
  ].flat();
}

/** The body of a request in the server's interface (OpenAI's). */
export function serverRequest({ messages, schema }: LanguageModelRequest): object {
  return {
    messages,
    ...(schema
      ? { response_format: { type: "json_schema", json_schema: { name: "answer", schema } } }
      : {}),
    chat_template_kwargs: { enable_thinking: false },
    cache_prompt: true,
  };
}

type Json = Readonly<Record<string, unknown>>;
const isJson = (value: unknown): value is Json => typeof value === "object" && value !== null;

/** What the server answered, or how it failed. */
export function serverAnswer(ok: boolean, said: unknown): string {
  if (isJson(said)) {
    const { error, choices } = said;
    if (isJson(error) && typeof error["message"] === "string") throw new Error(error["message"]);
    const choice: unknown = Array.isArray(choices) ? choices[0] : null;
    const message = isJson(choice) ? choice["message"] : null;
    const content = isJson(message) ? message["content"] : null;
    if (ok && typeof content === "string") return withoutThoughts(content);
  }
  throw new Error("the model gave no answer");
}

/** Why it ended: the kernel's doing, or the last thing it said of an error. */
export function endReason(code: number | null, signal: string | null, said: string): string {
  // 137: killed, as `yore-keep` tells it.
  if (signal === "SIGKILL" || code === 137) return "the computer ran out of memory for the model";
  const words = said
    .split("\n")
    .filter((line) => /error|failed|unable|yore-keep:/i.test(line))
    .at(-1)
    ?.replace(/^[\d.]+ [IWED] /, "")
    .trim();
  return words || `the program that runs the model ended (${String(code ?? signal)})`;
}

export async function startModelServer(options: ModelServerOptions): Promise<ModelServer> {
  const { lib, runtime, model, label, contextTokens, memoryBytes } = options;
  const folder = join(runtime, "yore/models");
  privateFolder(folder);
  const socket = join(folder, `${randomBytes(6).toString("hex")}.sock`);
  let program = join(lib, KEEP);
  let args = [
    "--read",
    model,
    "--socket",
    folder,
    join(lib, "llama/llama-server"),
    ...serverArguments({ socket, model, contextTokens, cores: availableParallelism() }),
  ];
  const systemdRun = "/usr/bin/systemd-run";
  if (existsSync(join(runtime, "systemd/private")) && existsSync(systemdRun)) {
    args = scopeArguments(
      scopeName("butler-model", randomBytes(4).toString("hex")),
      `Language model ${label}`,
      [program, ...args],
      await systemdRelease(systemdRun),
      // Pushed out to the disk it would answer nothing for minutes.
      [`MemoryMax=${String(memoryBytes)}`, "MemorySwapMax=0"],
    );
    program = systemdRun;
  }
  const environment: NodeJS.ProcessEnv = { PATH: "/usr/bin", LLAMA_CACHE: folder };
  // systemd-run asks the user's service manager by these; the server is told
  // nothing else, least of all by a LLAMA_ARG_… of the user's.
  for (const name of ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "HOME"])
    if (process.env[name]) environment[name] = process.env[name];

  const child = spawn(program, args, {
    cwd: "/",
    env: environment,
    // Its input stays open as long as this process lives (yore-keep).
    stdio: ["pipe", "ignore", "pipe"],
  });
  let said = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (words: string) => {
    said = (said + words).slice(-KEPT_WORDS);
  });
  child.stdin.on("error", () => {});
  let stopping = false;
  let ready = false;
  let ended: string | null = null;
  const whyEnded = () => ended;
  const gone = new Promise<void>((resolve) => {
    const end = (reason: string) => {
      if (ended !== null) return;
      ended = reason;
      void rm(socket, { force: true }).catch(() => {});
      resolve();
      if (ready && !stopping) options.onEnd(reason);
    };
    child.on("error", (error) => {
      end(error.message);
    });
    child.on("close", (code, signal) => {
      end(endReason(code, signal, said));
    });
  });

  const stop = (): Promise<void> => {
    stopping = true;
    child.stdin.end();
    return gone;
  };

  const call = (path: string, init: RequestInit = {}): Promise<Response> => {
    // An answer takes as long as it takes: only who asked ends it.
    const request: RequestInit & { unix: string; timeout: false } = {
      ...init,
      unix: socket,
      timeout: false,
    };
    return fetch(`http://localhost${path}`, request);
  };

  const until = Date.now() + START_MS;
  while (whyEnded() === null) {
    const healthy = await call("/health").then(
      (response) => response.ok,
      () => false,
    );
    if (healthy) break;
    if (Date.now() > until) {
      await stop();
      throw new Error("the model took too long to load");
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const failed = whyEnded();
  if (failed !== null) throw new Error(failed);
  ready = true;

  return {
    pid: child.pid,
    stop,
    async ask(request, signal) {
      const before = whyEnded();
      if (before !== null) throw new Error(before);
      try {
        const response = await call("/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(serverRequest(request)),
          ...(signal ? { signal } : {}),
        });
        const answer: unknown = await response.json().catch(() => null);
        return serverAnswer(response.ok, answer);
      } catch (error) {
        signal?.throwIfAborted();
        // One that is killed takes the answer with it: that is the reason.
        await Promise.race([gone, new Promise((resolve) => setTimeout(resolve, 200))]);
        const reason = whyEnded();
        throw reason === null ? error : new Error(reason);
      }
    },
  };
}
