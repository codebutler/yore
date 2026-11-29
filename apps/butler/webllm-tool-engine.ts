// The portable tool loop accepts scripted/partial model responses. Only the
// real WebLLM ingress requires its closed OpenAI request protocol.
import type { ChatCompletionRequestNonStreaming } from "@mlc-ai/web-llm";
import type { EngineChatRequest, EngineChatResponse, ToolTurnDeps } from "./tool-loop.ts";

interface NativeToolEngine {
  chat: {
    completions: {
      create(request: ChatCompletionRequestNonStreaming): Promise<EngineChatResponse>;
    };
  };
  interruptGenerate?(): void;
}

function nativeRequest(
  request: EngineChatRequest,
): request is EngineChatRequest & ChatCompletionRequestNonStreaming {
  if (
    "stream" in request &&
    request.stream !== undefined &&
    request.stream !== null &&
    request.stream !== false
  )
    return false;
  for (const message of request.messages) {
    if (
      message.role !== "system" &&
      message.role !== "user" &&
      message.role !== "assistant" &&
      message.role !== "tool"
    )
      return false;
    if (message.role === "tool" && typeof message.tool_call_id !== "string") return false;
    if (message.tool_calls !== undefined) {
      for (const call of message.tool_calls) {
        if (
          !("type" in call) ||
          call.type !== "function" ||
          typeof call.id !== "string" ||
          typeof call.function?.name !== "string" ||
          typeof call.function.arguments !== "string"
        )
          return false;
      }
    }
  }
  if (request.tools?.some((tool) => tool.type !== "function")) return false;
  if (
    request.tool_choice !== undefined &&
    request.tool_choice !== "auto" &&
    request.tool_choice !== "none"
  )
    return false;
  const format = request.response_format?.type;
  return (
    format === undefined ||
    format === "text" ||
    format === "json_object" ||
    format === "grammar" ||
    format === "structural_tag"
  );
}

/** Keep native request/response identity and invocation receivers across the seam. */
export function webLlmToolEngine(engine: NativeToolEngine): ToolTurnDeps["engine"] {
  return {
    chat: {
      completions: {
        create(request) {
          if (!nativeRequest(request))
            return Promise.reject(new TypeError("Tool loop produced an invalid WebLLM request"));
          return engine.chat.completions.create(request);
        },
      },
    },
    interruptGenerate() {
      engine.interruptGenerate?.();
    },
  };
}
