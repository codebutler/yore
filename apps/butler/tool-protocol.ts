// Grammar-constrained tool calling for Butler's LLM.
//
// WHY THIS SHAPE: WebLLM's native `tools`/`tool_choice` function calling is
// WIP and hard-whitelisted to a handful of 7–8B Hermes builds
// (`UnsupportedModelIdError` for anything else), so it's unavailable at
// Butler's ≤3B tier. But WebLLM's *Structured JSON Generation*
// (`response_format: { type: "json_object", schema }`) is a core WASM/XGrammar
// feature that works on ANY model — the docs explicitly recommend "manual
// function calling … for maximum flexibility" over the WIP path. So Butler
// does exactly what WebLLM's native Hermes path does INTERNALLY, generalized
// to every model: constrain the tool-decision output to a JSON schema, so the
// model's answer is valid BY CONSTRUCTION and needs only `JSON.parse` — no
// per-family formats, no tolerant regex recovery, no dangling-tag / fenced /
// stringified-arg handling (all of which existed only because free-text tool
// output from small models is garbage; a grammar makes that impossible).
//
// The turn is two-phase (index.js `runToolTurn`):
//   1. DECISION — generate under this module's schema → a JSON array of calls
//      (empty = "no tool needed / done"). Guaranteed parseable.
//   2. REPLY — after executing calls, an UNCONSTRAINED generation for the
//      natural-language answer. The prose reply is never JSON-shaped, so the
//      old "strip the tool_result fence the model parroted" hack is gone too.
//
// PURE leaf module (no imports): the vendored web-llm bundle can't load
// headless and the bun-test rule requires a clean headless import. index.js
// supplies plain tool specs ({name, description, parameters}) derived from
// TOOLS via z.toJSONSchema, and does all the engine I/O.

type ToolSpec = { name: string; description: string; parameters: object };
type ToolCall = { name: string; arguments: Record<string, unknown> };
type ToolResult = { name: string; result: string };

/**
 * JSON schema constraining the DECISION output: an array of tool calls. Each
 * call is a per-tool `anyOf` branch — `name` locked to that one tool (enum),
 * `arguments` locked to that tool's OWN parameter schema with
 * additionalProperties:false. XGrammar enforces this token-by-token, so the
 * model cannot emit an unknown tool, an argument object with a mangled/extra
 * key, or non-JSON. (A weaker `arguments: {type:"object"}` schema let Qwen
 * emit `{"app: ": "calculator"}` — a garbage key that then failed zod; the
 * per-tool schema makes the correct `{"app": …}` key the ONLY legal shape.)
 * An empty array is valid — it's how the model says "no tool needed / done".
 * @param {ToolSpec[]} specs
 */
export function buildToolCallSchema(specs: ToolSpec[]) {
  return {
    type: "array",
    items: {
      anyOf: specs.map((s) => ({
        type: "object",
        properties: {
          name: { enum: [s.name] },
          arguments: withNoExtraProps(s.parameters),
        },
        required: ["name", "arguments"],
        additionalProperties: false,
      })),
    },
  };
}

/**
 * Force additionalProperties:false on an arguments schema so the grammar
 * rejects extra/mangled keys. Falls back to an empty-object schema for a
 * no-arg tool.
 * @param {object | undefined} params
 */
function withNoExtraProps(params: object | undefined) {
  const base = params && typeof params === "object" ? params : { type: "object", properties: {} };
  return { ...base, additionalProperties: false };
}

/**
 * Decision-phase system prompt: a focused TOOL ROUTER — deliberately NOT the
 * chat persona. Feeding the "friendly chatbot, reply briefly" persona here
 * biases a small model toward chatting instead of routing (it returns [] and
 * then role-plays the action in prose). This step's only job is to pick tools;
 * the persona is applied in the reply phase (buildReplyPrompt). The OUTPUT
 * shape is enforced by the schema (buildToolCallSchema), so the prompt only
 * conveys intent + each tool's name/description/params. FEW-SHOT examples are
 * included because instructions alone don't reliably trigger tool calls on
 * ≤3B models (Llama 3.2 3B in particular returned [] and role-played the
 * action instead) — a couple of concrete request→array pairs move the call
 * rate far more than any wording. The examples are built from the real tool
 * set so they stay valid if tools change.
 *
 * `appVerbs` (optional) is a pre-formatted "appId: verb(args), …" catalog of
 * every app's real scriptable surface. Inlining it means the model never has
 * to CALL list_app_dictionary to discover verbs (a discovery step small models
 * skip) and can't hallucinate verbs like calc's non-existent "add"/"number" —
 * the real verbs (press/display/clear) are right there.
 * `runningApps` (optional) is a comma-list of apps that already have an open
 * window, so the model doesn't re-open one (calc is multi-window — a stray
 * open_app spawns a SECOND calculator).
 * @param {ToolSpec[]} specs
 * @param {{ appVerbs?: string, runningApps?: string }} [ctx]
 */
export function buildToolDecisionPrompt(
  specs: ToolSpec[],
  ctx: { appVerbs?: string; runningApps?: string } = {},
) {
  const { appVerbs = "", runningApps = "" } = ctx;
  const names = new Set(specs.map((s) => s.name));
  const catalog = specs
    .map((s) => `- ${s.name}: ${s.description}\n  parameters: ${JSON.stringify(s.parameters)}`)
    .join("\n");
  const verbSection = appVerbs
    ? `\n\nApp verbs for tell_app — use ONLY these exact verb names, never invent ` +
      `one; every app also supports the Standard Suite (launch, activate, quit, ` +
      `show, hide, windows):\n${appVerbs}\n`
    : "";
  const runningSection = runningApps
    ? `\n\nAlready open — the user is WORKING with these, so keep using them with ` +
      `tell_app rather than answering in your head, and do NOT open_app them ` +
      `again: ${runningApps}. (E.g. the calculator is open showing a result and ` +
      `the user says "add 20" → call evaluate IN the calculator, don't just ` +
      `reply with the number.)\n`
    : "";
  const examples = [];
  if (names.has("open_app")) {
    examples.push(`User: open the calculator\n[{"name":"open_app","arguments":{"app":"calc"}}]`);
  }
  if (names.has("get_time")) {
    examples.push(`User: what time is it?\n[{"name":"get_time","arguments":{}}]`);
  }
  if (names.has("tell_app")) {
    // Prefer a high-level verb (calc's evaluate) over a keypress sequence —
    // one call that matches how the request is phrased.
    examples.push(
      `User: what's 1+1 on the calculator\n` +
        `[{"name":"open_app","arguments":{"app":"calc"}},` +
        `{"name":"tell_app","arguments":{"app":"calc","verb":"evaluate","args":{"expression":"1+1"}}}]`,
    );
  }
  examples.push(`User: how are you today?\n[]`);
  return (
    `You are the tool-dispatch step for an assistant on "pc", a simulated ` +
    `computer. Decide which tools to call to carry out the user's latest ` +
    `message.\n\nAvailable tools:\n${catalog}\n\n` +
    `Answer directly WITHOUT tools when you can — greetings, general knowledge, ` +
    `standalone arithmetic. Only call a tool for something you genuinely cannot ` +
    `do yourself: opening or controlling an app, the real current time, listing ` +
    `this computer's apps. BUT if the user names an app ("on the calculator", ` +
    `"in Mail") OR is continuing to work in an app that's already open (see ` +
    `"Already open" below), use the app — e.g. once the calculator is open, do ` +
    `the arithmetic IN it, don't compute in your head.\n\n` +
    `When a tool IS needed: call the matching one (call list_apps first if ` +
    `you're unsure of an app id). Respond with a JSON array of calls, each ` +
    `{"name": <tool name>, "arguments": <object>}. Use [] ONLY for pure ` +
    `conversation that needs no tool, or once the previous results already ` +
    `answer the request.\n\n` +
    `open_app already opens AND focuses the app — never follow it with show, ` +
    `activate, or launch. As soon as the request is done, respond with [].\n\n` +
    `Prefer a high-level verb when the app offers one (e.g. calc's evaluate ` +
    `does a whole sum in one call — use it instead of pressing keys). When a ` +
    `task genuinely needs SEVERAL steps on one app, emit the COMPLETE ordered ` +
    `sequence of tell_app calls in a SINGLE array — not one action per turn — ` +
    `clearing state first if relevant, and repeating a call as many times as ` +
    `the task needs (the same key pressed twice is two separate calls).` +
    `${runningSection}${verbSection}\n\nExamples:\n${examples.join("\n")}`
  );
}

/**
 * Reply-phase system prompt: the persona, plus (when tools ran) a nudge to
 * speak plainly about what was done. Kept separate from the decision prompt so
 * the natural-language answer isn't polluted by "output JSON" instructions.
 * @param {string} persona
 * @param {boolean} usedTools
 */
export function buildReplyPrompt(persona: string, usedTools: boolean) {
  if (!usedTools) return persona;
  return (
    `${persona} You just used tools to help the user — tell them what you did ` +
    `and answer in plain words. Do not output JSON or any tool syntax.`
  );
}

function argumentRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Parse the grammar-constrained decision output into tool calls. Because the
 * output was schema-constrained this is just `JSON.parse` + a defensive filter
 * (drop anything without a string name / non-object arguments) — no regex, no
 * tolerant recovery. Returns [] on the (schema-precluded) parse failure.
 * @param {string} text
 * @returns {ToolCall[]}
 */
export function parseToolCalls(text: string): ToolCall[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const calls: ToolCall[] = [];
  const items: readonly unknown[] = parsed;
  for (const item of items) {
    if (
      item &&
      typeof item === "object" &&
      "name" in item &&
      typeof item.name === "string" &&
      item.name
    ) {
      const raw = "arguments" in item ? item.arguments : undefined;
      const args = argumentRecord(raw) ? raw : {};
      calls.push({ name: item.name, arguments: args });
    }
  }
  return calls;
}

/**
 * Render executed tool results as one text block to hand to the reply phase
 * (and to feed back for a further decision step). Plain text, role-agnostic —
 * no `<tool_response>` / ipython template shapes, because the reply is our own
 * unconstrained generation, not the model's trained tool-result turn.
 * @param {ToolResult[]} results
 */
export function formatToolResults(results: ToolResult[]) {
  return results.map((r) => `Result of ${r.name}: ${r.result}`).join("\n");
}
