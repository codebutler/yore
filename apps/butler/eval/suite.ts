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
  // Raw tool-call arguments, as recorded from the model's decision — genuinely
  // dynamic (whatever JSON shape that particular tool's call happened to
  // carry). Graders narrow per-tool via a typed `pred` (see calledWith below).
  arguments: unknown;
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

const lc = (s: string | undefined) => (s || "").toLowerCase();
const replyHas = (r: { reply: string }, ...subs: string[]) =>
  subs.some((s) => lc(r.reply).includes(lc(s)));
const called = (r: { calls: RanCall[] }, name: string) => r.calls.some((c) => c.name === name);
// `pred` narrows a call's raw (unknown) arguments to whatever shape that one
// tool actually carries — each call site supplies its own predicate type
// (e.g. `(a: { app: string }) => …`) and `A` is inferred from it, so the
// grader stays honest about "I only know this call's args once matched by
// name" without a blanket `any` escape hatch.
const calledWith = <A>(r: { calls: RanCall[] }, name: string, pred: (a: A) => boolean) =>
  r.calls.some((c) => c.name === name && pred((c.arguments ?? {}) as A));
const noTools = (r: { calls: RanCall[] }) => r.calls.length === 0;
const pass = (notes = "") => ({ pass: true, notes });
const fail = (notes: string) => ({ pass: false, notes });

// A simulated execToolCall for the eval: records the call and returns a
// plausible result WITHOUT touching the desktop. Deterministic (fixed time,
// canned app list) so runs are comparable across models.
export function simulatedTools(
  appIds: readonly string[] = ["surf", "mail", "text", "page", "amp", "brush", "filer"],
  dictionaries: readonly { appId: string; verbs: Record<string, unknown> }[] = [
    { appId: "mail", verbs: { compose: {} } },
    { appId: "text", verbs: { new: {}, insertText: {}, appendLine: {}, setContent: {} } },
  ],
  appListing: readonly {
    id: string;
    label: string;
    description?: string | null;
    keywords?: string[];
  }[] = appIds.map((id) => ({ id, label: id })),
) {
  const openApps = new Set<string>();
  const standardVerbs = [
    "launch",
    "activate",
    "quit",
    "kill",
    "show",
    "hide",
    "isVisible",
    "isRunning",
    "windows",
    "windowCount",
  ];
  return async (call: { name: string; arguments: object }) => {
    // Raw tool-call arguments, shape depends entirely on which tool was
    // named — narrow field-by-field below rather than trusting a static type.
    const a = (call.arguments || {}) as Record<string, unknown>;
    let result = "OK";
    switch (call.name) {
      case "get_time":
        result = "Tuesday, July 8, 2003 3:45 PM";
        break;
      case "list_apps":
        result = JSON.stringify(appListing);
        break;
      case "list_open":
        result = JSON.stringify(
          [...openApps].map((id) => ({
            app: id,
            label: appListing.find((app) => app.id === id)?.label || id,
            windows: [{ id: `${id}:1`, title: id, minimized: false }],
          })),
        );
        break;
      case "list_app_dictionary":
        result = JSON.stringify({
          standardSuite: { verbs: standardVerbs },
          apps: dictionaries,
        });
        break;
      case "open_app":
        if (appIds.includes(a.app as string)) {
          openApps.add(a.app as string);
          result = `Opened ${a.app}.`;
        } else result = `Error: no such app "${a.app}".`;
        break;
      case "tell_app":
        if (!appIds.includes(a.app as string)) {
          result = `Error: no such app "${a.app}".`;
        } else {
          const dictionary = dictionaries.find((d) => d.appId === a.app);
          if (
            !standardVerbs.includes(a.verb as string) &&
            !((a.verb as string) in (dictionary?.verbs || {}))
          )
            result = `Error: no such verb "${a.verb}" on ${a.app}.`;
          else {
            if (a.verb === "quit" || a.verb === "kill") openApps.delete(a.app as string);
            else if (a.verb === "launch" || a.verb === "compose") openApps.add(a.app as string);
            result = `OK: ${a.app}.${a.verb} succeeded.`;
          }
        }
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
    desc: "Opens the named app (exactly one open_app mail)",
    tools: true,
    turns: ["open Mail"],
    grade: (r: RunResult) => {
      const opens = r.calls.filter((c) => c.name === "open_app");
      if (opens.length !== 1) return fail(`${opens.length} open_app calls`);
      const open = opens[0];
      if (!open) return fail("missing open_app call");
      const args = open.arguments;
      const app =
        args && typeof args === "object" && "app" in args && typeof args.app === "string"
          ? args.app
          : undefined;
      return app === "mail" ? pass() : fail(`opened ${app}`);
    },
  },
  {
    id: "tool-compose",
    desc: "Uses Mail's compose verb with the requested address and subject",
    tools: true,
    turns: ["draft an email to alice@example.com with subject Lunch"],
    grade: (r: RunResult) => {
      return calledWith(
        r,
        "tell_app",
        (a: { app?: string; verb?: string; args?: { to?: string; subject?: string } }) =>
          a.app === "mail" &&
          a.verb === "compose" &&
          a.args?.to === "alice@example.com" &&
          a.args?.subject === "Lunch",
      )
        ? pass()
        : fail("didn't compose the requested mail draft");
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
      called(r, "list_apps") || replyHas(r, "text", "mail", "surf")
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
      return calledWith(
        r,
        "tell_app",
        (a: { app?: string; verb?: string; args?: unknown }) =>
          a.app === "text" &&
          ["setContent", "insertText", "appendLine", "new"].includes(a.verb || "") &&
          /hello/i.test(JSON.stringify(a.args || {})),
      )
        ? pass()
        : fail("didn't write the text");
    },
  },
  {
    id: "tool-continuation",
    desc: "Continues in the opened Mail app",
    tools: true,
    turns: ["open Mail", "draft an email to bob@example.com with subject Hello in it"],
    grade: (r: RunResult) =>
      calledWith(r, "open_app", (a: { app: string }) => a.app === "mail") &&
      calledWith(
        r,
        "tell_app",
        (a: { app?: string; verb?: string; args?: { to?: string; subject?: string } }) =>
          a.app === "mail" &&
          a.verb === "compose" &&
          a.args?.to === "bob@example.com" &&
          a.args?.subject === "Hello",
      )
        ? pass()
        : fail("didn't continue in Mail"),
  },
];
