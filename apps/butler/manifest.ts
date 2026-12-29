import { CREDITS, SPEECH_CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Butler",
  kind: "app",
  category: "personal",
  icon: "px-robot",
  description: "AI assistant that can open apps and answer questions.",
  credits: [CREDITS.webLlm, CREDITS.llamaCpp, CREDITS.vercelAiSdk, ...SPEECH_CREDITS],
  keywords: ["ai", "assistant", "chat", "chatbot", "llm", "agent", "helper", "gpt", "claude"],
  help: "apps/butler/help.md",
  module: () => import("./index.ts"),

  // The LLM model weights, as "files"-kind packages (one per picker entry —
  // see sdk/system/packages/internal/registry.ts): those the browser's engine
  // takes, and the same models for the program that runs them on Linux. A
  // computer offers only the ones it can keep. All optional: Butler installs
  // the ONE model the user picks via ensurePackage(pkgId)
  // at load time, so nothing calls ensureApp("butler") — this field exists
  // so Add/Remove Programs attributes the packages to Butler.
  packages: [
    { id: "butler-qwen3-0.6b", optional: true },
    { id: "butler-llama-3.2-1b", optional: true },
    { id: "butler-qwen2.5-3b", optional: true },
    { id: "butler-llama-3.2-3b", optional: true },
    { id: "butler-qwen3.5-4b", optional: true },
    { id: "butler-qwen3.5-9b", optional: true },
    { id: "butler-gguf-qwen3-0.6b", optional: true },
    { id: "butler-gguf-llama-3.2-1b", optional: true },
    { id: "butler-gguf-qwen2.5-3b", optional: true },
    { id: "butler-gguf-llama-3.2-3b", optional: true },
    { id: "butler-gguf-qwen3.5-4b", optional: true },
    { id: "butler-gguf-qwen3.5-9b", optional: true },
  ],

  // Scriptable surface — see docs/app-isolation.md §4. These verbs
  // recreate the classic Microsoft Agent Character object (the API behind
  // Clippy, Merlin, Genie, Peedy, …) on top of Butler's robot sprite, so
  // scripts — and Butler's own LLM via tell_app — can drive the character:
  // Play an animation, Speak (with TTS + lip-sync), Think (thought
  // balloon), MoveTo a screen location, GestureAt a point, or Stop.
  // Reference: https://learn.microsoft.com/en-us/windows/win32/lwef/agent-states
  scripting: () => import("./scripting.ts"),
  verbs: {
    play: {
      description:
        "Play a character animation by name. Accepts the Microsoft Agent " +
        "Standard Animation Set — e.g. Greet, Wave, Acknowledge, Congratulate, " +
        "Confused, Decline, Explain, Pleased, Sad, Surprised, Think, " +
        "GestureLeft/Right/Up/Down, LookLeft/Right/Up/Down. Call animations() " +
        "for the full list. Unknown names fall back to a neutral idle.",
      args: { animation: "string" },
      returns: { type: "void" },
    },
    speak: {
      description:
        "Speak a line of text out loud (synthesized voice + lip-sync), " +
        "showing it in Butler's reply area. Does not consult the AI model.",
      args: { text: "string" },
      returns: { type: "void" },
    },
    think: {
      description:
        "Write a silent line of text into Butler's reply area (no audio), " +
        "the way a Microsoft Agent character 'thinks' — as opposed to speak, " +
        "which voices it.",
      args: { text: "string" },
      returns: { type: "void" },
    },
    moveTo: {
      description:
        "Glide the character window to a screen location (x, y in pixels). " +
        "Optional speed is the glide duration in milliseconds (default 1000; " +
        "0 jumps instantly), matching MS Agent's MoveTo.",
      args: {
        x: "num",
        y: "num",
        speed: { type: "num", optional: true },
      },
      returns: { type: "void" },
    },
    gestureAt: {
      description:
        "Point/gesture toward a screen location (x, y in pixels). The " +
        "character plays the appropriate directional gesture, like MS Agent's " +
        "GestureAt.",
      args: { x: "num", y: "num" },
      returns: { type: "void" },
    },
    stop: {
      description:
        "Stop all queued and in-flight requests — cancel the current " +
        "animation, drop the thought balloon, and halt speech (MS Agent's Stop).",
      args: {},
      returns: { type: "void" },
    },
    animations: {
      description:
        "Return the list of animation names play() accepts (the Microsoft " +
        "Agent Standard Animation Set).",
      args: {},
      returns: { type: "list" },
      raises: false, // read-only query — don't raise the window (issue #440)
    },
  },
};
