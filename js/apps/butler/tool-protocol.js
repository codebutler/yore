// Native tool-calling protocol for Butler's LLM — per-model-family prompt
// building, tool-call parsing, and tool-result formatting.
//
// WHY THIS EXISTS: the @browser-ai/web-llm AI-SDK provider implements tools
// by injecting a generic text protocol into the prompt — a competing "You
// are a helpful AI assistant" persona, a wall of tool JSON, and literal
// ```tool_call / ```tool_result fence examples that small models parrot
// back verbatim (and, worse, use to ROLE-PLAY fake tool interactions in
// prose). None of our ≤3B models were trained on that protocol, so tool
// mode degraded every model that used it.
//
// WebLLM's own native `request.tools` path is whitelisted to 7–8B Hermes
// models only, so it's unavailable at Butler's size tier. What IS available
// to every model is its chat template: each model family was TRAINED on a
// specific tool-calling text format, and emitting exactly that format is
// the reliable path. This module speaks those trained formats:
//
// - "hermes" family (Qwen 2.5 / Qwen 3, Hermes-*): function signatures in
//   a `<tools>…</tools>` block, calls emitted as `<tool_call>{json}</tool_call>`,
//   results fed back as `<tool_response>…</tool_response>` blocks inside a
//   USER turn (the Qwen/Hermes chat templates render tool results exactly
//   this way; the MLC qwen2/qwen3 conv templates have no "tool" role).
// - "llama" family (Llama 3.2 Instruct): function JSON in the system
//   prompt, calls emitted as a bare `{"name": …, "parameters": {…}}`
//   message (Meta's documented lightweight-model format), results fed back
//   as a role:"tool" message — the MLC llama-3_1 conv template renders that
//   role as `<|start_header_id|>ipython`, Llama's trained tool-result turn.
//
// This is a PURE leaf module (no imports — the vendored web-llm bundle
// can't load headless, and the bun-test rule requires clean headless
// import). index.js supplies plain-JSON tool specs ({name, description,
// parameters}) derived from TOOLS via z.toJSONSchema, and plain strings.

/**
 * @typedef {{ name: string, description: string, parameters: object }} ToolSpec
 * @typedef {{ name: string, arguments: Record<string, any> }} ToolCall
 * @typedef {{ name: string, result: string }} ToolResult
 * @typedef {"hermes" | "llama"} ToolFamily
 */

/**
 * Which trained tool format a model speaks. Qwen's official template IS the
 * Hermes format, so both map together; unknown models default to hermes —
 * it's the most widely adopted convention among small instruct models.
 * @param {string} modelId
 * @returns {ToolFamily}
 */
export function familyOf(modelId) {
  if (/^Llama[-_]/i.test(modelId)) return "llama";
  return "hermes";
}

/**
 * Build the system prompt: Butler's persona followed by the model family's
 * OWN trained tool section (verbatim-shaped — the value of this whole
 * module is that these are the exact formats from the models' chat
 * templates / vendor docs, not an invented protocol).
 * @param {ToolFamily} family
 * @param {string} persona   Butler's system prompt (buildSystemContent()).
 * @param {ToolSpec[]} specs
 */
export function buildToolSystemPrompt(family, persona, specs) {
  if (family === "llama") {
    // Meta's documented custom-tool prompt for Llama 3.2 lightweight
    // models, minus their "You are a helpful assistant" opener (Butler's
    // persona already establishes identity; doubled personas are exactly
    // what broke the old provider protocol).
    const functions = specs.map((s) => JSON.stringify(s)).join("\n");
    return (
      `${persona}\n\n` +
      `You have tool calling capabilities. When you receive a tool call response, use the output to format an answer to the original user question.\n\n` +
      `If you decide to invoke any of the function(s), you MUST put it in the format of {"name": function name, "parameters": dictionary of argument name and its value}. You SHOULD NOT include any other text in the response if you call a function.\n\n` +
      functions
    );
  }
  // Hermes / Qwen — the "# Tools" section verbatim from Qwen's chat template.
  const signatures = specs.map((s) => JSON.stringify({ type: "function", function: s })).join("\n");
  return (
    `${persona}\n\n` +
    `# Tools\n\n` +
    `You may call one or more functions to assist with the user query.\n\n` +
    `You are provided with function signatures within <tools></tools> XML tags:\n` +
    `<tools>\n${signatures}\n</tools>\n\n` +
    `For each function call, return a json object with function name and arguments within <tool_call></tool_call> XML tags:\n` +
    `<tool_call>\n{"name": <function-name>, "arguments": <args-json-object>}\n</tool_call>`
  );
}

/**
 * Normalize one raw parsed call candidate into a ToolCall, or null if it
 * isn't one. Accepts `arguments` (hermes) or `parameters` (llama) keys;
 * tolerates stringified argument objects.
 * @param {any} obj
 * @returns {ToolCall | null}
 */
function normalizeCall(obj) {
  if (!obj || typeof obj !== "object" || typeof obj.name !== "string" || !obj.name) return null;
  let args = obj.arguments ?? obj.parameters ?? {};
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      args = {};
    }
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) args = {};
  return { name: obj.name, arguments: args };
}

/** @param {string} text */
function tidyProse(text) {
  return text.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Extract tool calls from a model reply, per family. Returns the calls plus
 * the remaining conversational prose (either may be empty).
 * @param {ToolFamily} family
 * @param {string} text
 * @returns {{ calls: ToolCall[], prose: string }}
 */
export function parseToolCalls(family, text) {
  if (family === "llama") return parseLlama(text);
  return parseHermes(text);
}

/** @param {string} text */
function parseHermes(text) {
  const calls = [];
  let prose = text;
  // Closed <tool_call>…</tool_call> blocks.
  prose = prose.replace(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g, (m, body) => {
    try {
      const parsed = JSON.parse(body);
      for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
        const call = normalizeCall(item);
        if (call) calls.push(call);
      }
    } catch {
      // Unparseable block — drop it from prose anyway (it's protocol
      // noise, not something to show the user).
    }
    return "";
  });
  // Dangling open tag (generation truncated mid-call): try the remainder.
  const dangling = prose.indexOf("<tool_call>");
  if (dangling !== -1) {
    const body = prose.slice(dangling + "<tool_call>".length).trim();
    try {
      const call = normalizeCall(JSON.parse(body));
      if (call) calls.push(call);
    } catch {
      // Not recoverable JSON — just strip the fragment below.
    }
    prose = prose.slice(0, dangling);
  }
  return { calls, prose: tidyProse(prose) };
}

/** @param {string} text */
function parseLlama(text) {
  // Models sometimes wrap the call in a markdown fence despite the
  // instructions — unwrap before parsing.
  let t = text.trim();
  const fenced = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  if (fenced) t = fenced[1].trim();

  /** @param {string} candidate */
  const tryParse = (candidate) => {
    try {
      const parsed = JSON.parse(candidate);
      const items = Array.isArray(parsed) ? parsed : [parsed];
      const calls = items.map(normalizeCall).filter((c) => c !== null);
      return calls.length === items.length && calls.length > 0 ? calls : null;
    } catch {
      return null;
    }
  };

  // Whole message is the call (Meta's instructed shape).
  const whole = tryParse(t);
  if (whole) return { calls: whole, prose: "" };

  // Mixed prose + call: find an embedded {"name": …} object and try
  // progressively shorter tails from the last closing brace.
  const start = t.search(/\{\s*"name"\s*:/);
  if (start !== -1) {
    for (let end = t.lastIndexOf("}"); end > start; end = t.lastIndexOf("}", end - 1)) {
      const calls = tryParse(t.slice(start, end + 1));
      if (calls) {
        const prose = t.slice(0, start) + t.slice(end + 1);
        return { calls, prose: tidyProse(prose) };
      }
    }
  }
  return { calls: [], prose: tidyProse(text) };
}

/**
 * Format executed tool results as the message(s) to append before the next
 * generation step, in the family's trained format.
 * @param {ToolFamily} family
 * @param {ToolResult[]} results
 * @returns {Array<{ role: string, content: string }>}
 */
export function toolResultMessages(family, results) {
  if (family === "llama") {
    // One role:"tool" message (renders as Llama's ipython turn). Multiple
    // results are combined — the MLC conversation builder is strict about
    // message ordering, so never emit consecutive tool messages.
    const content =
      results.length === 1
        ? results[0].result
        : JSON.stringify(results.map((r) => ({ name: r.name, result: r.result })));
    return [{ role: "tool", content }];
  }
  // Hermes / Qwen: <tool_response> blocks inside a single user turn — the
  // qwen2/qwen3 chat templates render tool results exactly this way.
  const blocks = results.map((r) => `<tool_response>\n${r.result}\n</tool_response>`);
  return [{ role: "user", content: blocks.join("\n") }];
}
