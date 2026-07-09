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

/**
 * @typedef {{ name: string, description: string, parameters: object }} ToolSpec
 * @typedef {{ name: string, arguments: Record<string, any> }} ToolCall
 * @typedef {{ name: string, result: string }} ToolResult
 */

/**
 * JSON schema constraining the DECISION output: an array of tool calls, each
 * with a `name` locked to a real tool (enum) and an `arguments` object.
 * XGrammar enforces this token-by-token, so the model cannot emit an unknown
 * tool name, a non-object arguments field, or non-JSON. An empty array is
 * valid — it's how the model says "no tool needed / done". Per-tool argument
 * shapes are validated at execution (zod), not baked into the grammar, which
 * keeps the schema to the widely-supported `enum` + `object` subset rather
 * than relying on `anyOf`/`const` grammar support.
 * @param {ToolSpec[]} specs
 */
export function buildToolCallSchema(specs) {
  return {
    type: "array",
    items: {
      type: "object",
      properties: {
        name: { type: "string", enum: specs.map((s) => s.name) },
        arguments: { type: "object" },
      },
      required: ["name", "arguments"],
    },
  };
}

/**
 * Decision-phase system prompt: a focused TOOL ROUTER — deliberately NOT the
 * chat persona. Feeding the "friendly chatbot, reply briefly" persona here
 * biases a small model toward chatting instead of routing (it returns [] and
 * then role-plays the action in prose). This step's only job is to pick tools;
 * the persona is applied in the reply phase (buildReplyPrompt). The OUTPUT
 * shape is enforced by the schema (buildToolCallSchema), so the prompt only
 * conveys intent + each tool's name/description/params.
 * @param {ToolSpec[]} specs
 */
export function buildToolDecisionPrompt(specs) {
  const catalog = specs
    .map((s) => `- ${s.name}: ${s.description}\n  parameters: ${JSON.stringify(s.parameters)}`)
    .join("\n");
  return (
    `You are the tool-dispatch step for an assistant on "pc", a simulated ` +
    `computer. Decide which tools to call to carry out the user's latest ` +
    `message.\n\nAvailable tools:\n${catalog}\n\n` +
    `If the user asks you to DO something a tool can do — open or control an ` +
    `app, look something up, check the time — you MUST call the matching tool ` +
    `(call list_apps first if you're unsure of an app id). Respond with a JSON ` +
    `array of calls, each {"name": <tool name>, "arguments": <object>}. Use [] ` +
    `ONLY for pure conversation that needs no tool, or once the previous ` +
    `results already answer the request.`
  );
}

/**
 * Reply-phase system prompt: the persona, plus (when tools ran) a nudge to
 * speak plainly about what was done. Kept separate from the decision prompt so
 * the natural-language answer isn't polluted by "output JSON" instructions.
 * @param {string} persona
 * @param {boolean} usedTools
 */
export function buildReplyPrompt(persona, usedTools) {
  if (!usedTools) return persona;
  return (
    `${persona} You just used tools to help the user — tell them what you did ` +
    `and answer in plain words. Do not output JSON or any tool syntax.`
  );
}

/**
 * Parse the grammar-constrained decision output into tool calls. Because the
 * output was schema-constrained this is just `JSON.parse` + a defensive filter
 * (drop anything without a string name / non-object arguments) — no regex, no
 * tolerant recovery. Returns [] on the (schema-precluded) parse failure.
 * @param {string} text
 * @returns {ToolCall[]}
 */
export function parseToolCalls(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const calls = [];
  for (const item of parsed) {
    if (item && typeof item === "object" && typeof item.name === "string" && item.name) {
      const args =
        item.arguments && typeof item.arguments === "object" && !Array.isArray(item.arguments)
          ? item.arguments
          : {};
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
export function formatToolResults(results) {
  return results.map((r) => `Result of ${r.name}: ${r.result}`).join("\n");
}
