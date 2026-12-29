// Run one eval scenario against a model and grade it. Dependency-injected
// (model + execToolCall + specs + persona) so suite.test.ts drives it with a
// MOCK model headless, and scripts/eval/ drives it with a REAL one. Tools-on
// scenarios go through the real tool loop (runToolTurn); tools-off scenarios
// are one plain answer.

import type { LanguageModelMessage } from "../../../sdk/system/language-models.ts";
import { conversation, runToolTurn, type ToolTurnDeps } from "../tool-loop.ts";
import type { Scenario, RanCall } from "./suite.ts";

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

export async function runScenario(
  scenario: Scenario,
  deps: {
    model: ToolTurnDeps["model"];
    execToolCall: ToolTurnDeps["execToolCall"];
    specs: ToolTurnDeps["specs"];
    persona?: string;
  },
): Promise<{
  calls: RanCall[];
  reply: string;
  ms: number;
  steps: number;
  grade: { pass: boolean; notes: string };
}> {
  const { model, execToolCall, specs, persona = "You are B.U.T.L.E.R." } = deps;
  const history: LanguageModelMessage[] = [];
  const allCalls: RanCall[] = [];
  let elapsedMs = 0;
  let last: {
    calls: RanCall[];
    reply: string;
    ms: number;
    steps: number;
  } = { calls: [], reply: "", ms: 0, steps: 0 };

  for (const userTurn of scenario.turns) {
    history.push({ role: "user", content: userTurn });
    // Record every executed call (name + args + result) for grading.
    const recExec = async (call: { name: string; arguments: object }) => {
      const r = await execToolCall(call);
      allCalls.push({ name: call.name, arguments: call.arguments, result: r.result });
      return r;
    };
    const t0 = now();
    let text = "";
    if (scenario.tools) {
      const out = await runToolTurn(
        persona,
        history,
        { model, execToolCall: recExec, specs },
        new AbortController().signal,
      );
      text = out.text;
    } else {
      text = await model.ask({ messages: conversation(persona, history) });
    }
    history.push({ role: "assistant", content: text });
    elapsedMs += now() - t0;
    last = { calls: allCalls, reply: text, ms: elapsedMs, steps: allCalls.length };
  }

  return { ...last, grade: scenario.grade(last) };
}

/**
 * Aggregate per-model results into a scorecard row.
 * @param {Array<{ scenario: { tools: boolean },
 *   result: { grade: { pass: boolean }, ms: number } }>} runs
 */
export function scorecard(
  runs: Array<{
    scenario: { tools: boolean };
    result: { grade: { pass: boolean }; ms: number };
  }>,
) {
  const bucket = (tools: boolean) => runs.filter((r) => r.scenario.tools === tools);
  const rate = (
    rs: { scenario: { tools: boolean }; result: { grade: { pass: boolean }; ms: number } }[],
  ) => (rs.length ? rs.filter((r) => r.result.grade.pass).length / rs.length : 0);
  const avgMs = (
    rs: { scenario: { tools: boolean }; result: { grade: { pass: boolean }; ms: number } }[],
  ) => (rs.length ? rs.reduce((s, r) => s + r.result.ms, 0) / rs.length : 0);
  const chat = bucket(false);
  const tool = bucket(true);
  return {
    chatPass: rate(chat),
    toolPass: rate(tool),
    overallPass: rate(runs),
    avgChatMs: Math.round(avgMs(chat)),
    avgToolMs: Math.round(avgMs(tool)),
  };
}
