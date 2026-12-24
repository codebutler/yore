// The tool-turn loop, apart from index.ts so it can be driven by a
// SCRIPTED MOCK MODEL in tests (tool-loop.test.ts). Real model inference
// needs more than we can get in CI — but the model was
// never where the bugs were. The LOOP is: parse the decision, dedup/stop,
// sequence + execute calls, feed results, generate the reply. Every
// self-inflicted bug this path has had (dropping a legit repeated call among
// them) lives here, and a mock model that returns canned tool-call JSON
// exercises all of it.
//
// Dependencies are injected (the model's `ask`, execToolCall, the derived
// specs) so the loop has no DOM/registry/engine imports of its own — index.ts
// wires the real deps, the test wires fakes.

import {
  buildReplyPrompt,
  buildToolCallSchema,
  buildToolDecisionPrompt,
  formatToolResults,
  parseToolCalls,
} from "./tool-protocol.ts";
import type { LanguageModelMessage, OpenLanguageModel } from "../../sdk/system/language-models.ts";
import { itemAt } from "../../sdk/std/array.ts";

// Multi-step cap. Each step is a full generation; 4 covers the deepest real
// chain (list_apps → open_app → confirmation) with one to spare.
export const MAX_TOOL_STEPS = 4;

type Role = LanguageModelMessage["role"];
type Turn = { role: Role; content: string };

// Merge consecutive same-role turns — a model's chat template is strict about
// ordering (a failed generation can leave two user turns back to back, and the
// loop appends tool results as a user turn after the question).
function appendMerged(into: Turn[], role: Role, content: string) {
  const prev = itemAt(into, into.length - 1);
  if (prev && prev.role === role) prev.content += `\n\n${content}`;
  else into.push({ role, content });
}

/** What a model is asked to go on from: the system prompt, then the turns. */
export function conversation(system: string, history: readonly LanguageModelMessage[]): Turn[] {
  const turns: Turn[] = [{ role: "system", content: system }];
  for (const m of history) appendMerged(turns, m.role, m.content);
  return turns;
}

export interface ToolTurnDeps {
  model: Pick<OpenLanguageModel, "ask">;
  execToolCall: (call: {
    name: string;
    arguments: object;
  }) => Promise<{ name: string; result: string }>;
  specs: Array<{ name: string; description: string; parameters: object }>;
  appVerbs?: string;
  runningApps?: string;
  log?: (msg: string, ...a: unknown[]) => void;
  /** Whether the log has what the tools answered, or only how long it was. */
  logResults?: boolean;
}

/** A tool's result may be the text of a document: the log has it only on demand. */
const resultInLog = ({ logResults }: ToolTurnDeps, result: string): string =>
  logResults ? result : `${String(result.length)} characters`;

/**
 * One turn with tools, in two phases: (1) a decision loop whose answer follows
 * a JSON schema (output valid by construction; parseToolCalls is JSON.parse),
 * (2) one unconstrained prose reply. A stopped turn says nothing.
 */
export async function runToolTurn(
  persona: string,
  history: readonly LanguageModelMessage[],
  deps: ToolTurnDeps,
  signal: AbortSignal,
) {
  const { model, execToolCall, specs, appVerbs = "", runningApps = "" } = deps;
  const log = deps.log ?? (() => {});
  const schema = buildToolCallSchema(specs);
  const decision = conversation(buildToolDecisionPrompt(specs, { appVerbs, runningApps }), history);
  const allResults: { name: string; result: string }[] = [];
  let lastToolResult = null as string | null;
  // Stop only when the model repeats the EXACT SAME whole plan two steps
  // running (a genuine stuck loop). We do NOT dedup individual calls —
  // legitimate sequences repeat a call (calc 1+1 presses "1" twice).
  let lastPlan = "";
  const isStopped = () => signal.aborted;
  try {
    for (let step = 0; step < MAX_TOOL_STEPS; step++) {
      if (signal.aborted) break;
      const text = await model.ask({ messages: decision, schema }, signal);
      log(`tool decision ${String(step)}:`, text);
      const calls = parseToolCalls(text);
      if (!calls.length) break;
      const plan = JSON.stringify(calls);
      if (plan === lastPlan) break; // identical plan again → stuck, stop
      lastPlan = plan;
      decision.push({ role: "assistant", content: text });
      const results: { name: string; result: string }[] = [];
      for (const call of calls) {
        if (isStopped()) break;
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
    const reply = conversation(buildReplyPrompt(persona, usedTools), [
      ...history,
      ...(usedTools
        ? [{ role: "user" as const, content: `[Tool results]\n${formatToolResults(allResults)}` }]
        : []),
    ]);
    return { text: await model.ask({ messages: reply }, signal), lastToolResult };
  } catch (error) {
    if (signal.aborted) return { text: "", lastToolResult };
    throw error;
  }
}
