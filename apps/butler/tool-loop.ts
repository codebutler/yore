// The tool-turn loops, extracted from index.js so they can be driven by a
// SCRIPTED MOCK ENGINE in tests (tool-loop.test.js). Real model inference
// needs a WebGPU adapter we can't get headless/in CI — but the model was
// never where the bugs were. The LOOP is: parse the decision, dedup/stop,
// sequence + execute calls, feed results, generate the reply. Every
// self-inflicted bug this path has had (dropping a legit repeated call,
// passing the schema as an object, not stripping <think>) lives here, and a
// mock engine that returns canned tool-call JSON exercises all of it.
//
// Dependencies are injected (the engine's create() interface, execToolCall,
// the derived specs/prompaux) so the loop has no DOM/registry/WebLLM imports
// of its own — index.js wires the real deps, the test wires fakes.

import {
  buildReplyPrompt,
  buildToolCallSchema,
  buildToolDecisionPrompt,
  formatToolResults,
  parseToolCalls,
} from "./tool-protocol.ts";
import { itemAt } from "../../sdk/std/array.ts";

// Multi-step cap. Each step is a full generation; 4 covers the deepest real
// chain (list_apps → open_app → confirmation) with one to spare.
export const MAX_TOOL_STEPS = 4;

// The engine dependency is duck-typed against WebLLM's OpenAI-style
// chat-completions surface, minimal enough that both the real MLCEngine
// (llm.ts's getRawEngine()) and tool-loop.test.ts's scripted mock satisfy it
// structurally. `tool_calls`/`tool_call_id` are the native-FC fields
// (runNativeToolTurn only); the grammar loop (runGrammarToolTurn) never
// populates them.
export interface EngineChatMessage {
  role: string;
  content: string;
  tool_calls?: EngineToolCall[];
  tool_call_id?: string;
}
export interface EngineToolCall {
  id?: string;
  function?: { name?: string; arguments?: string };
}
export interface EngineChatRequest {
  messages: EngineChatMessage[];
  response_format?: { type: string; schema?: string };
  tools?: { type: string; function: { name: string; description: string; parameters: object } }[];
  tool_choice?: string;
}
export interface EngineChatResponse {
  choices?: { message?: { content?: string | null; tool_calls?: EngineToolCall[] } }[];
}

// Merge consecutive same-role turns — the engine's conversation builder is
// strict about ordering (a failed generation can leave two user turns back to
// back, and the loop appends tool results as a user turn after the question).
function appendMerged(into: { role: string; content: string }[], role: string, content: string) {
  const prev = itemAt(into, into.length - 1);
  if (prev && prev.role === role) prev.content += `\n\n${content}`;
  else into.push({ role, content });
}

const stripThink = (s: string | undefined | null) =>
  (s ?? "").replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim();

/**
 * @typedef {object} ToolTurnDeps
 * @property {{ chat: { completions: { create(req: EngineChatRequest): Promise<EngineChatResponse | null | undefined> } }, interruptGenerate?: () => void }} engine
 * @property {(call: { name: string, arguments: object }) => Promise<{ name: string, result: string }>} execToolCall
 * @property {Array<{ name: string, description: string, parameters: object }>} specs
 * @property {string} [appVerbs]
 * @property {string} [runningApps]
 * @property {object} [extra]   extra_body etc. merged into every create()
 * @property {(msg: string, ...a: unknown[]) => void} [log]
 */
export interface ToolTurnDeps {
  engine: {
    chat: {
      completions: {
        create(req: EngineChatRequest): Promise<EngineChatResponse | null | undefined>;
      };
    };
    interruptGenerate?: () => void;
  };
  execToolCall: (call: {
    name: string;
    arguments: object;
  }) => Promise<{ name: string; result: string }>;
  specs: Array<{ name: string; description: string; parameters: object }>;
  appVerbs?: string;
  runningApps?: string;
  extra?: object;
  log?: (msg: string, ...a: unknown[]) => void;
  /** Whether the log has what the tools answered, or only how long it was. */
  logResults?: boolean;
}

/** A tool's result may be the text of a document: the log has it only on demand. */
const resultInLog = ({ logResults }: ToolTurnDeps, result: string): string =>
  logResults ? result : `${String(result.length)} characters`;

/**
 * GRAMMAR strategy — two-phase: (1) a decision loop constrained by an XGrammar
 * JSON schema (output valid by construction; parseToolCalls is JSON.parse),
 * (2) one unconstrained prose reply.
 * @param {string} persona
 * @param {Array<{ role: string, content: string }>} history
 * @param {ToolTurnDeps} deps
 * @param {AbortSignal} signal
 */
export async function runGrammarToolTurn(
  persona: string,
  history: Array<{ role: string; content: string }>,
  deps: ToolTurnDeps,
  signal: AbortSignal,
) {
  const { engine, execToolCall, specs, appVerbs = "", runningApps = "", extra = {} } = deps;
  const log = deps.log ?? (() => {});
  // WebLLM's grammar compiler takes the schema as a JSON *string*, not an
  // object (passing an object throws "Cannot pass non-string to std::string").
  const schema = JSON.stringify(buildToolCallSchema(specs));
  const onAbort = () => engine.interruptGenerate?.();
  signal.addEventListener("abort", onAbort);
  try {
    const decision = [
      { role: "system", content: buildToolDecisionPrompt(specs, { appVerbs, runningApps }) },
    ];
    for (const m of history) appendMerged(decision, m.role, m.content);
    const allResults: { name: string; result: string }[] = [];
    let lastToolResult = null as string | null;
    // Stop only when the model repeats the EXACT SAME whole plan two steps
    // running (a genuine stuck loop). We do NOT dedup individual calls —
    // legitimate sequences repeat a call (calc 1+1 presses "1" twice).
    let lastPlan = "";
    for (let step = 0; step < MAX_TOOL_STEPS; step++) {
      if (signal.aborted) break;
      const res = await engine.chat.completions.create({
        messages: decision,
        response_format: { type: "json_object", schema },
        ...extra,
      });
      const text = stripThink(itemAt(res?.choices ?? [], 0)?.message?.content);
      log(`tool decision ${String(step)}:`, text);
      const calls = parseToolCalls(text);
      if (!calls.length) break;
      const plan = JSON.stringify(calls);
      if (plan === lastPlan) break; // identical plan again → stuck, stop
      lastPlan = plan;
      decision.push({ role: "assistant", content: text });
      const results: { name: string; result: string }[] = [];
      for (const call of calls) {
        const r = await execToolCall(call);
        log("tool:", call.name, call.arguments, "→", resultInLog(deps, r.result));
        results.push(r);
        lastToolResult = r.result;
      }
      allResults.push(...results);
      appendMerged(decision, "user", formatToolResults(results));
    }
    if (signal.aborted) return { text: "", lastToolResult };

    // Reply phase — natural language, unconstrained.
    const usedTools = allResults.length > 0;
    const reply = [{ role: "system", content: buildReplyPrompt(persona, usedTools) }];
    for (const m of history) appendMerged(reply, m.role, m.content);
    if (usedTools) {
      appendMerged(reply, "user", `[Tool results]\n${formatToolResults(allResults)}`);
    }
    const res = await engine.chat.completions.create({ messages: reply, ...extra });
    return { text: stripThink(itemAt(res?.choices ?? [], 0)?.message?.content), lastToolResult };
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/**
 * NATIVE strategy — pass `tools` to the engine, drive the standard OpenAI
 * function-calling loop off `message.tool_calls`. The drop-in for when models
 * reliably do native FC; unreached until a model sets nativeTools:true.
 * @param {string} persona
 * @param {Array<{ role: string, content: string }>} history
 * @param {ToolTurnDeps} deps
 * @param {AbortSignal} signal
 */
export async function runNativeToolTurn(
  persona: string,
  history: Array<{ role: string; content: string }>,
  deps: ToolTurnDeps,
  signal: AbortSignal,
) {
  const { engine, execToolCall, specs, extra = {} } = deps;
  const log = deps.log ?? (() => {});
  const tools = specs.map((s) => ({
    type: "function",
    function: { name: s.name, description: s.description, parameters: s.parameters },
  }));
  const messages: EngineChatMessage[] = [{ role: "system", content: persona }];
  for (const m of history) appendMerged(messages, m.role, m.content);
  let lastToolResult = null as string | null;
  const onAbort = () => engine.interruptGenerate?.();
  signal.addEventListener("abort", onAbort);
  try {
    for (let step = 0; step < MAX_TOOL_STEPS; step++) {
      if (signal.aborted) break;
      const res = await engine.chat.completions.create({
        messages,
        tools,
        tool_choice: "auto",
        ...extra,
      });
      const msg: { content?: string | null; tool_calls?: EngineToolCall[] } = itemAt(
        res?.choices ?? [],
        0,
      )?.message ?? { content: "" };
      const toolCalls = msg.tool_calls ?? [];
      if (!toolCalls.length) return { text: stripThink(msg.content), lastToolResult };
      messages.push({ role: "assistant", content: msg.content ?? "", tool_calls: toolCalls });
      for (const tc of toolCalls) {
        let args: unknown = {};
        try {
          args = JSON.parse(tc.function?.arguments ?? "{}");
        } catch {
          args = {};
        }
        const name = tc.function?.name ?? "";
        const callArgs = typeof args === "object" && args !== null ? args : {};
        const r = await execToolCall({ name, arguments: callArgs });
        log("tool (native):", name, callArgs, "→", resultInLog(deps, r.result));
        lastToolResult = r.result;
        messages.push({ role: "tool", tool_call_id: tc.id, content: r.result });
      }
    }
    return { text: "", lastToolResult };
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
