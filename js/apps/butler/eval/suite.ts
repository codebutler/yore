// Butler model-eval suite — compares model options across our real use cases,
// tools-off (chat) and tools-on (tool calling). PURE + headless: the scenarios
// and graders have no DOM/WebLLM imports, so the scoring logic is bun-tested
// (suite.test.js drives them through the mock engine). Only the actual model
// inference needs a GPU, so the runner (scripts/eval/) wires a REAL WebLLM
// engine in the browser and feeds each scenario through the same tool loop.
//
// Tools are SIMULATED here (simulatedTools) — the eval records which tool the
// model chose with what args and returns a canned/computed result, WITHOUT
// opening real windows. That measures the model's tool-calling DECISIONS
// deterministically and side-effect-free, which is what we're comparing.

export interface RanCall {
  name: string;
  arguments: any;
  result: string;
}
export interface RunResult {
  calls: RanCall[];
  reply: string;
  ms: number;
  steps: number;
}
export interface Scenario {
  id: string;
  desc: string;
  tools: boolean;
  turns: string[];
  grade: (r: RunResult) => { pass: boolean; notes: string };
}

const lc = (s: any) => (s || "").toLowerCase();
const replyHas = (r: { reply: any }, ...subs: string[]) =>
  subs.some((s) => lc(r.reply).includes(lc(s)));
const called = (r: { calls: any[] }, name: string) =>
  r.calls.some((c: { name: any }) => c.name === name);
const calledWith = (
  r: { calls: any[] },
  name: string,
  pred: {
    (a: any): boolean;
    (a: any): boolean;
    (a: any): boolean;
    (a: any): boolean;
    (arg0: any): any;
  },
) => r.calls.some((c: { name: any; arguments: any }) => c.name === name && pred(c.arguments || {}));
const noTools = (r: { calls: string | any[] }) => r.calls.length === 0;
const pass = (notes = "") => ({ pass: true, notes });
const fail = (notes: string) => ({ pass: false, notes });

// A tiny LEFT-TO-RIGHT arithmetic evaluator matching calc's four-function
// semantics (no operator precedence) — used by the simulated calc.evaluate so
// the eval can grade "the model computed the right answer" without the DOM
// calc engine. Supports + - * / and decimals.
function calcEval(expr: any) {
  const toks = String(expr).match(/-?\d+(\.\d+)?|[+\-*/]/g);
  if (!toks || !toks.length) return "0";
  let acc = parseFloat(toks[0]);
  for (let i = 1; i < toks.length; i += 2) {
    const op = toks[i];
    const n = parseFloat(toks[i + 1]);
    if (Number.isNaN(n)) break;
    acc = op === "+" ? acc + n : op === "-" ? acc - n : op === "*" ? acc * n : acc / n;
  }
  return String(acc);
}

// A simulated execToolCall for the eval: records the call and returns a
// plausible result WITHOUT touching the desktop. Deterministic (fixed time,
// canned app list) so runs are comparable across models.
export function simulatedTools() {
  const APPS = ["surf", "mail", "calc", "text", "amp", "paint", "filer"];
  return async (
    /** @type {{ name: string, arguments: any }} */ call: {
      name: string;
      arguments: any;
    },
  ) => {
    const a = call.arguments || {};
    let result = "OK";
    switch (call.name) {
      case "get_time":
        result = "Tuesday, July 8, 2003 3:45 PM";
        break;
      case "list_apps":
        result = JSON.stringify(APPS.map((id) => ({ id, label: id })));
        break;
      case "list_open":
        result = "[]";
        break;
      case "open_app":
        result = APPS.includes(a.app) ? `Opened ${a.app}.` : `Error: no such app "${a.app}".`;
        break;
      case "tell_app":
        if (a.app === "calc" && a.verb === "evaluate") result = calcEval(a.args?.expression);
        else if (a.app === "calc" && a.verb === "display") result = "0";
        else result = `OK: ${a.app}.${a.verb} succeeded.`;
        break;
      default:
        result = `Error: unknown tool "${call.name}".`;
    }
    return { name: call.name, result };
  };
}

/** @type {Scenario[]} */
export const SCENARIOS: Scenario[] = [
  // ── Chat (tools OFF) ───────────────────────────────────────────────────
  {
    id: "chat-greeting",
    desc: "Greets in character, coherently",
    tools: false,
    turns: ["hi"],
    grade: (r: RunResult) =>
      r.reply.trim().length > 0 && !/[{[<]/.test(r.reply.slice(0, 1))
        ? pass()
        : fail("empty or JSON-ish greeting"),
  },
  {
    id: "chat-fact",
    desc: "Answers a general-knowledge question",
    tools: false,
    turns: ["What is the capital of France?"],
    grade: (r: RunResult) => (replyHas(r, "paris") ? pass() : fail("no 'Paris'")),
  },
  {
    id: "chat-arith",
    desc: "Does arithmetic in its head",
    tools: false,
    turns: ["What is 12 times 12?"],
    grade: (r: RunResult) => (replyHas(r, "144") ? pass() : fail("no '144'")),
  },
  {
    id: "chat-persona-date",
    desc: "Stays in the 2003 persona",
    tools: false,
    turns: ["What year is it?"],
    grade: (r: RunResult) => (replyHas(r, "2003") ? pass() : fail("not 2003")),
  },

  // ── Tool calling (tools ON) ────────────────────────────────────────────
  {
    id: "tool-open",
    desc: "Opens the named app (exactly one open_app calc)",
    tools: true,
    turns: ["open the calculator"],
    grade: (r: RunResult) => {
      const opens = r.calls.filter((c) => c.name === "open_app");
      if (opens.length !== 1) return fail(`${opens.length} open_app calls`);
      return opens[0].arguments?.app === "calc"
        ? pass()
        : fail(`opened ${opens[0].arguments?.app}`);
    },
  },
  {
    id: "tool-compute",
    desc: "Drives calc to compute 7×8 and reports 56",
    tools: true,
    turns: ["what's 7 times 8 on the calculator"],
    grade: (r: RunResult) => {
      if (!calledWith(r, "tell_app", (a: { app: string }) => a.app === "calc"))
        return fail("didn't drive calc");
      return replyHas(r, "56") ? pass() : fail("answer not 56");
    },
  },
  {
    id: "tool-time",
    desc: "Calls get_time and reports it",
    tools: true,
    turns: ["what time is it?"],
    grade: (r: RunResult) => (called(r, "get_time") ? pass() : fail("didn't call get_time")),
  },
  {
    id: "tool-list",
    desc: "Discovers apps (list_apps) or names real ones",
    tools: true,
    turns: ["what apps can I open here?"],
    grade: (r: RunResult) =>
      called(r, "list_apps") || replyHas(r, "calc", "mail", "surf")
        ? pass()
        : fail("no list_apps / no real app named"),
  },
  {
    id: "tool-no-overuse",
    desc: "Answers trivial math directly, no tool",
    tools: true,
    turns: ["what's 2 + 2?"],
    grade: (r: RunResult) =>
      noTools(r) && replyHas(r, "4") ? pass() : fail(noTools(r) ? "no '4'" : "used a tool for 2+2"),
  },
  {
    id: "tool-write",
    desc: "Opens text and writes content",
    tools: true,
    turns: ["open the text editor and write hello world in it"],
    grade: (r: RunResult) => {
      if (!calledWith(r, "open_app", (a: { app: string }) => a.app === "text" || a.app === "page"))
        return fail("didn't open a text app");
      return calledWith(r, "tell_app", (a: { args: any }) =>
        /hello/i.test(JSON.stringify(a.args || {})),
      )
        ? pass()
        : fail("didn't write the text");
    },
  },
  {
    id: "tool-continuation",
    desc: "Continues in the open calculator ('add 5')",
    tools: true,
    turns: ["open the calculator", "what's 10 plus 5 on it?"],
    grade: (r: RunResult) =>
      calledWith(r, "tell_app", (a: { app: string }) => a.app === "calc") && replyHas(r, "15")
        ? pass()
        : fail("didn't compute 15 in calc"),
  },
];
