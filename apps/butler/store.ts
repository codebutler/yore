// store.ts — Butler's reactive state + persistence. DOM-free (no-DOM gate): it
// owns the UI-state signals the view binds to (loading / generating / synth /
// speaking / loaded / load-progress / thinking-spinner tick), the derived status
// label + input enable/read-only computeds, the in-memory conversation (the
// persisted-for-context message log — Butler intentionally starts each launch
// fresh), and the localStorage prefs (model / voice / tools / engine). The LLM
// orchestration lives in index.ts and the character/speech in butler-window.ts;
// both drive these signals. No module-level mutable state — createButlerStore()
// builds a fresh instance per launch (the factory-closure rule).

import { isUnknownArray } from "../../sdk/std/array.ts";
import { computed, signal, type ReadSignal, type Signal } from "../../sdk/std/signal.ts";
import { makeFreshChat } from "./storage.ts";
import { statusLabelText } from "./butler-model.ts";
import { readLocalStorage, writeLocalStorage } from "../../sdk/system/prefs/storage.ts";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  name?: string;
  ts: number;
}
export interface Chat {
  schema: 2;
  id: string;
  model: string;
  voice?: boolean;
  tools?: boolean;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
}

// User prefs (model / voice / tools / engine) persist across launches via
// localStorage; conversation messages do not.
const PREFS_KEY = "butler:prefs";
export type ButlerProactiveMode = "off" | "tray" | "tips";

export interface ButlerPrefs {
  model?: string;
  voice?: boolean;
  tools?: boolean;
  engine?: string;
  /** Unsolicited tips: off | tray attention only | character tips. Default tips. */
  proactive?: ButlerProactiveMode;
  /** Speak proactive tips (when mode is tips). Default true. */
  proactiveVoice?: boolean;
  /** Tip ids the user chose "Don't show again" for. */
  dismissedTips?: string[];
}

// Stored JSON is foreign input; only the preference fields consumed by the
// controller are admitted. Extra metadata on a valid record remains intact.
function isButlerPrefs(value: unknown): value is ButlerPrefs {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return (
    (!("model" in value) || typeof value.model === "string") &&
    (!("voice" in value) || typeof value.voice === "boolean") &&
    (!("tools" in value) || typeof value.tools === "boolean") &&
    (!("engine" in value) || typeof value.engine === "string") &&
    (!("proactive" in value) ||
      value.proactive === "off" ||
      value.proactive === "tray" ||
      value.proactive === "tips") &&
    (!("proactiveVoice" in value) || typeof value.proactiveVoice === "boolean") &&
    (!("dismissedTips" in value) ||
      (isUnknownArray(value.dismissedTips) &&
        value.dismissedTips.every((tip) => typeof tip === "string")))
  );
}

export interface ButlerStore {
  // Reactive UI state (the view binds these).
  loading: Signal<boolean>;
  loadProgress: Signal<number | null>;
  generating: Signal<boolean>;
  synth: Signal<boolean>;
  speaking: Signal<boolean>;
  loaded: Signal<boolean>;
  /** The engine put its model away while nobody used it: the next thing said
   *  wakes it again. */
  dozing: Signal<boolean>;
  hasChat: Signal<boolean>;
  thinkingTick: Signal<number>;
  // Derived.
  statusLabel: ReadSignal<string>;
  asleep: ReadSignal<boolean>;
  ready: ReadSignal<boolean>;
  busy: ReadSignal<boolean>;
  inputEnabled: ReadSignal<boolean>;
  inputReadOnly: ReadSignal<boolean>;

  // Conversation (plain state — context only, not reactive markup).
  chat: Chat | null;
  newChat(opts?: { model?: string; voice?: boolean; tools?: boolean }): undefined;
  pushUser(content: string): undefined;
  pushAssistant(content: string): undefined;
  messagesForModel(): { role: ChatMessage["role"]; content: string }[];
  model(): string;
  voiceOn(): boolean;
  setVoice(on: boolean): undefined;
  toolsOn(): boolean;
  setTools(on: boolean): undefined;

  // Generation lifecycle helpers (drive `generating` + the spinner interval).
  setGenerating(on: boolean): undefined;

  // Prefs.
  loadPrefs(): ButlerPrefs;
  savePrefs(prefs: ButlerPrefs): undefined;

  dispose(): undefined;
}

export function createButlerStore(): ButlerStore {
  const loading = signal(false);
  const loadProgress = signal<number | null>(null);
  const generating = signal(false);
  const synth = signal(false);
  const speaking = signal(false);
  const loaded = signal(false);
  const dozing = signal(false);
  const hasChat = signal(false);
  const thinkingTick = signal(0);

  const asleep = computed(() => !loaded.get() && !loading.get());
  const ready = computed(() => hasChat.get() && loaded.get() && !loading.get());
  const busy = computed(() => generating.get() || speaking.get() || synth.get());
  const statusLabel = computed(() =>
    statusLabelText({
      loading: loading.get(),
      loadProgress: loadProgress.get(),
      generating: generating.get(),
      synth: synth.get(),
      speaking: speaking.get(),
      ready: ready.get(),
      thinkingTick: thinkingTick.get(),
    }),
  );
  // Input is always visible; disabled while not ready (loading / no chat;
  // one that only dozes takes it),
  // read-only (keeps focus styling, not greyed) while a turn is in flight.
  const inputEnabled = computed(
    () => ready.get() || (hasChat.get() && dozing.get() && !loading.get()),
  );
  const inputReadOnly = computed(() => ready.get() && busy.get());

  let chat: Chat | null = null;
  let spinnerTimer: ReturnType<typeof setInterval> | null = null;

  function stopSpinner(): void {
    if (spinnerTimer) {
      clearInterval(spinnerTimer);
      spinnerTimer = null;
    }
    thinkingTick.set(0);
  }

  return {
    loading,
    loadProgress,
    generating,
    synth,
    speaking,
    loaded,
    dozing,
    hasChat,
    thinkingTick,
    statusLabel,
    asleep,
    ready,
    busy,
    inputEnabled,
    inputReadOnly,

    get chat() {
      return chat;
    },
    set chat(next: Chat | null) {
      chat = next;
      hasChat.set(!!next);
    },

    newChat({ model, voice, tools } = {}) {
      chat = makeFreshChat({ model }) as Chat;
      if (voice === false) chat.voice = false;
      if (tools === true) chat.tools = true;
      hasChat.set(true);
    },
    pushUser(content) {
      chat?.messages.push({ role: "user", content, ts: Date.now() });
    },
    pushAssistant(content) {
      chat?.messages.push({ role: "assistant", content, ts: Date.now() });
    },
    messagesForModel() {
      return (chat?.messages ?? []).map((m) => ({ role: m.role, content: m.content }));
    },
    model() {
      return chat?.model ?? "";
    },
    voiceOn() {
      return chat?.voice !== false;
    },
    setVoice(on) {
      if (chat) chat.voice = on ? undefined : false;
    },
    toolsOn() {
      return !!chat?.tools;
    },
    setTools(on) {
      if (chat) chat.tools = on;
    },

    setGenerating(on) {
      generating.set(on);
      if (on) {
        if (!spinnerTimer) {
          spinnerTimer = setInterval(() => {
            thinkingTick.set(thinkingTick.get() + 1);
          }, 100);
        }
      } else {
        stopSpinner();
      }
    },

    loadPrefs() {
      try {
        const stored: unknown = JSON.parse(readLocalStorage(PREFS_KEY) ?? "{}");
        return isButlerPrefs(stored) ? stored : {};
      } catch {
        return {};
      }
    },
    savePrefs(prefs) {
      if (!writeLocalStorage(PREFS_KEY, JSON.stringify(prefs))) {
        console.warn("[butler] prefs save failed");
      }
    },

    dispose() {
      stopSpinner();
    },
  };
}
