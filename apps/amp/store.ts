// store.ts — Amp's reactive player state + library, DOM-free (no-DOM gate) and
// headless-importable. Replaces the classic module-level `player` mutable
// object: every piece of UI state the toolkit view / driver reacts to is a
// signal here, plus the persisted mode flags (shuffle / repeat / remaining /
// backend). The heavy, non-reactive playback plumbing (the parsed MIDI, the
// raw buffer, the <audio> element, the backend instance, the rAF loops) stays
// in index.ts's closure — this store holds only what the UI observes. No
// module-level mutable state: createAmpStore() builds a fresh instance per
// launch (the factory-closure rule).

import { computed, signal, type ReadSignal, type Signal } from "../../sdk/std/signal.ts";
import { storage as rawStorage } from "../../sdk/system/prefs/app-state.ts";
import type { Track } from "./amp-model.ts";
import { currentBackendKey } from "./amp-model.ts";

export type VizMode = "wave" | "circle" | "bars" | "milkdrop";
export type RepeatMode = "off" | "all" | "one";
export type DisplayState = "playing" | "paused" | "stopped";
export type PanelId = "viz" | "playlist" | "sequencer";

export interface AmpStore {
  // Playback UI state.
  playing: Signal<boolean>;
  displayState: Signal<DisplayState>;
  currentItem: Signal<Track | null>;
  audioMode: Signal<boolean>;
  // Time readout (formatted strings the display grid binds).
  timeCur: Signal<string>;
  timeTot: Signal<string>;
  // Modes (persisted, apart from vizMode).
  vizMode: Signal<VizMode>;
  shuffle: Signal<boolean>;
  repeatMode: Signal<RepeatMode>;
  showRemaining: Signal<boolean>;
  // Backend selection (persisted).
  backendName: Signal<string>;
  soundfont: Signal<string>;
  isCatMode: ReadSignal<boolean>;
  // Volume mirror of audio.js.
  muted: Signal<boolean>;
  volume: Signal<number>;
  // Panel open/closed (mirrors cluster subordinate visibility).
  panelOpen: Record<PanelId, Signal<boolean>>;
  // MilkDrop preferences (persisted): shuffle, lock, and the last preset shown, by name.
  milkdropShuffle: Signal<boolean>;
  milkdropLocked: Signal<boolean>;
  milkdropPreset: Signal<string | null>;

  // Library (plain state — the playlist is driver-rendered).
  library: Track[];
  setLibrary(items: Track[]): void;
  reorderLibrary(order: string[]): void;
  currentIndex(): number;

  // Persistence.
  setShuffle(on: boolean): void;
  cycleRepeat(): void;
  setShowRemaining(on: boolean): void;
  setBackend(name: string, soundfont: string | null): void;
  backendKey(): string;
  setMilkdropShuffle(on: boolean): void;
  setMilkdropLocked(on: boolean): void;
  setMilkdropPreset(name: string): void;
  /** `localStorage["yore.amp.milkdropDebug"]="1"`: trace MilkDrop as `[amp-milkdrop]` lines. */
  milkdropDebug(): boolean;
}

const MILKDROP_SHUFFLE_KEY = "yore-amp-milkdrop-shuffle";
const MILKDROP_LOCKED_KEY = "yore-amp-milkdrop-locked";
const MILKDROP_PRESET_KEY = "yore-amp-milkdrop-preset";
const MILKDROP_DEBUG_KEY = "yore.amp.milkdropDebug";

// app-state.js is untyped JS with null-default params, so its inferred
// `get`/`getJson` signatures don't accept a non-null default at the call
// site (same gap documented in js/midi-fluidsynth.ts's `getStoredString`) —
// cast the module to the structural shape this file actually calls.
interface AmpStorage {
  get(key: string, defaultValue: string): string;
  getBool(key: string, defaultValue?: boolean): boolean;
  set(key: string, value: string): void;
  setBool(key: string, value: boolean): void;
  remove(key: string): void;
}
const storage = rawStorage as unknown as AmpStorage;

export function createAmpStore(): AmpStore {
  const playing = signal(false);
  const displayState = signal<DisplayState>("stopped");
  const currentItem = signal<Track | null>(null);
  const audioMode = signal(false);
  const timeCur = signal("0:00");
  const timeTot = signal("─");

  const vizMode = signal<VizMode>("wave");
  const shuffle = signal<boolean>(storage.getBool("yore-shuffle"));
  const repeatMode = signal<RepeatMode>((storage.get("yore-repeat", "off") as RepeatMode) || "off");
  const showRemaining = signal<boolean>(storage.getBool("yore-show-remaining"));

  const backendName = signal<string>(storage.get("yore-backend", "fluidsynth"));
  const soundfont = signal<string>(storage.get("yore-soundfont", ""));
  const isCatMode = computed(() => backendName.get() === "hybrid");

  const muted = signal(false);
  const volume = signal(0.8);

  const panelOpen: Record<PanelId, Signal<boolean>> = {
    viz: signal(false),
    playlist: signal(false),
    sequencer: signal(false),
  };

  const milkdropShuffle = signal<boolean>(storage.getBool(MILKDROP_SHUFFLE_KEY, true));
  const milkdropLocked = signal<boolean>(storage.getBool(MILKDROP_LOCKED_KEY, false));
  const milkdropPreset = signal<string | null>(storage.get(MILKDROP_PRESET_KEY, "") || null);

  let library: Track[] = [];

  return {
    playing,
    displayState,
    currentItem,
    audioMode,
    timeCur,
    timeTot,
    vizMode,
    shuffle,
    repeatMode,
    showRemaining,
    backendName,
    soundfont,
    isCatMode,
    muted,
    volume,
    panelOpen,
    milkdropShuffle,
    milkdropLocked,
    milkdropPreset,

    get library() {
      return library;
    },
    setLibrary(items) {
      library = items;
    },
    reorderLibrary(order) {
      const byFile = new Map(library.map((t) => [t.file, t]));
      library = order.map((f) => byFile.get(f)).filter((t): t is Track => !!t);
    },
    currentIndex() {
      const cur = currentItem.get();
      if (!cur) return -1;
      return library.findIndex((t) => t.file === cur.file);
    },

    setShuffle(on) {
      shuffle.set(on);
      storage.setBool("yore-shuffle", on);
    },
    cycleRepeat() {
      const order: RepeatMode[] = ["off", "all", "one"];
      const currentIndex = order.indexOf(repeatMode.get());
      const next = order[(currentIndex + 1) % order.length];
      if (!next) throw new Error("Repeat mode order is empty");
      repeatMode.set(next);
      storage.set("yore-repeat", next);
    },
    setShowRemaining(on) {
      showRemaining.set(on);
      storage.setBool("yore-show-remaining", on);
    },
    setBackend(name, sf) {
      backendName.set(name);
      storage.set("yore-backend", name);
      if (sf) {
        soundfont.set(sf);
        storage.set("yore-soundfont", sf);
      } else {
        soundfont.set("");
        storage.remove("yore-soundfont");
      }
    },
    backendKey() {
      return currentBackendKey(backendName.get(), soundfont.get());
    },
    setMilkdropShuffle(on) {
      milkdropShuffle.set(on);
      storage.setBool(MILKDROP_SHUFFLE_KEY, on);
    },
    setMilkdropLocked(on) {
      milkdropLocked.set(on);
      storage.setBool(MILKDROP_LOCKED_KEY, on);
    },
    setMilkdropPreset(name) {
      milkdropPreset.set(name);
      storage.set(MILKDROP_PRESET_KEY, name);
    },
    milkdropDebug() {
      return storage.get(MILKDROP_DEBUG_KEY, "") === "1";
    },
  };
}
