// Run one eval scenario against an engine and grade it. Dependency-injected
// (engine + execToolCall + specs + persona) so suite.test.js drives it with a
// MOCK engine headless, and scripts/eval/ drives it with a REAL WebLLM engine
// in the browser. Tools-on scenarios go through the real tool loop
// (runGrammarToolTurn); tools-off scenarios do a plain chat completion.

import { runGrammarToolTurn } from "../tool-loop.ts";
import type { Scenario } from "./suite.ts";

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
const stripThink = (s: any) => (s ?? "").replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim();

/**
 * @param {import('./suite.ts').Scenario} scenario
 * @param {{ engine: any, execToolCall: (c:any)=>Promise<{name:string,result:string}>,
 *   specs: any[], persona?: string, extra?: object }} deps
 * @returns {Promise<{ calls: any[], reply: string, ms: number, steps: number,
 *   grade: { pass: boolean, notes: string } }>}
 */
export async function runScenario(
  scenario: Scenario,
  deps: {
    engine: any;
    execToolCall: (c: any) => Promise<{ name: string; result: string }>;
    specs: any[];
    persona?: string;
    extra?: object;
  },
): Promise<{
  calls: any[];
  reply: string;
  ms: number;
  steps: number;
  grade: { pass: boolean; notes: string };
}> {
  const { engine, execToolCall, specs, persona = "You are B.U.T.L.E.R.", extra = {} } = deps;
  const history: { role: string; content: string }[] = [];
  let last: {
    calls: { name: string; arguments: unknown; result: string }[];
    reply: string;
    ms: number;
    steps: number;
  } = { calls: [], reply: "", ms: 0, steps: 0 };

  for (const userTurn of scenario.turns) {
    history.push({ role: "user", content: userTurn });
    const calls: { name: any; arguments: any; result: string }[] = [];
    // Record every executed call (name + args + result) for grading.
    const recExec = async (call: { name: any; arguments: any }) => {
      const r = await execToolCall(call);
      calls.push({ name: call.name, arguments: call.arguments, result: r.result });
      return r;
    };
    const t0 = now();
    let text = "";
    if (scenario.tools) {
      const out = await runGrammarToolTurn(
        persona,
        history,
        { engine, execToolCall: recExec, specs, extra },
        new AbortController().signal,
      );
      text = out.text;
    } else {
      const res = await engine.chat.completions.create({
        messages: [{ role: "system", content: persona }, ...history],
        ...extra,
      });
      text = stripThink(res?.choices?.[0]?.message?.content);
    }
    history.push({ role: "assistant", content: text });
    last = { calls, reply: text, ms: now() - t0, steps: calls.length };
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
  ) =>
    rs.length
      ? rs.filter((r: { result: { grade: { pass: any } } }) => r.result.grade.pass).length /
        rs.length
      : 0;
  const avgMs = (rs: any[]) =>
    rs.length
      ? rs.reduce((s: any, r: { result: { ms: any } }) => s + r.result.ms, 0) / rs.length
      : 0;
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
