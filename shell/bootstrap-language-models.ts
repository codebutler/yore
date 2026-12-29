import { bindLanguageModelHost } from "../sdk/platform/language-models.ts";
import { webLlmHost } from "../sdk/platform/vendors/web-llm/host.ts";

// The browser host runs language models on WebGPU. Binding it loads nothing:
// the engine comes with the first model that is opened.
export const releaseLanguageModels = bindLanguageModelHost(webLlmHost);
