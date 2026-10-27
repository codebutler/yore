/**
 * MilkDrop preset policy for Amp's visualizer: which preset plays next, how
 * far back "previous" goes, when to auto-advance, which key does what, and
 * how a single click is told apart from the first half of a double click.
 *
 * Pure and DOM-free (no imports): the visualizer driver feeds it a count, the
 * preset names, a random source and a clock, and loads whatever index it
 * answers with. State lives in factory closures only.
 */

/** A preset plays this long before the next one is drawn. */
export const AUTO_ADVANCE_MS = 15000;

/** How long a first click waits for a second before it counts as single. */
export const DOUBLE_CLICK_MS = 300;

/** Presets remembered for "previous"; the oldest fall off the back. */
const MAX_HISTORY = 200;

export interface PresetPlaylist {
  /** The preset showing now (index into the pack); null for an empty pack. */
  readonly current: number | null;
  readonly shuffle: boolean;
  readonly locked: boolean;
  /**
   * The next preset. After going back through `previous()`, this first
   * replays history forward; once at its end it draws a new one (shuffled or
   * in index order), skipping failed presets. Returns the current preset when
   * nothing else can be drawn.
   */
  next(): number;
  /** One step back through the presets actually shown; null at the start. */
  previous(): number | null;
  /** Jump to a specific preset; it joins history like any other change. */
  choose(index: number): number;
  markFailed(index: number): void;
  setShuffle(on: boolean): void;
  /** Unlocking restarts the auto-advance interval from the next `tick`. */
  setLocked(on: boolean): void;
  /**
   * The index to load when AUTO_ADVANCE_MS has passed since the last
   * `noteChanged`, unless locked. Fires once per interval: the clock restarts
   * from the tick that fired, so the caller's own `noteChanged` after loading
   * only needs to re-anchor it.
   */
  tick(nowMs: number): number | null;
  /** Tell the playlist a preset was just put on screen at `nowMs`. */
  noteChanged(nowMs: number): void;
}

export interface PresetPlaylistOptions {
  count: number;
  names: readonly string[];
  shuffle: boolean;
  locked: boolean;
  /** The preset to restore; unknown or null picks the first by policy. */
  startName: string | null;
  /** Uniform [0, 1); injected so shuffles are reproducible. */
  random: () => number;
}

/** A Fisher-Yates permutation of 0..count-1 less `exclude`. */
function permutation(count: number, exclude: number | null, random: () => number): number[] {
  const out: number[] = [];
  for (let i = 0; i < count; i++) if (i !== exclude) out.push(i);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const held = out[i] as number;
    out[i] = out[j] as number;
    out[j] = held;
  }
  return out;
}

/** Move a leading `avoid` out of first place so a reshuffle never opens with it. */
function avoidLeading(order: number[], avoid: number | null): void {
  if (avoid === null || order.length < 2 || order[0] !== avoid) return;
  const held = order[0] as number;
  order[0] = order[1] as number;
  order[1] = held;
}

export function createPresetPlaylist(o: PresetPlaylistOptions): PresetPlaylist {
  const count = Math.max(0, Math.floor(o.count));
  let shuffle = o.shuffle;
  let locked = o.locked;
  const failed = new Set<number>();
  const history: number[] = [];
  let pos = -1;
  let order: number[] = [];
  let orderPos = 0;
  let changedAt: number | null = null;

  const shown = (): number | null => (pos >= 0 ? (history[pos] as number) : null);

  function remember(index: number): void {
    history.length = pos + 1;
    history.push(index);
    pos++;
    if (history.length > MAX_HISTORY) {
      history.shift();
      pos--;
    }
  }

  /** Start a fresh shuffle cycle that treats `played` as already visited. */
  function restartCycle(played: number | null): void {
    order = permutation(count, played, o.random);
    orderPos = 0;
  }

  function drawShuffled(): number | null {
    const here = shown();
    for (let tries = 0; tries < count * 2 + 2; tries++) {
      if (orderPos >= order.length) {
        order = permutation(count, null, o.random);
        avoidLeading(order, here);
        orderPos = 0;
      }
      const candidate = order[orderPos++] as number;
      if (failed.has(candidate) || (candidate === here && count > 1)) continue;
      return candidate;
    }
    return null;
  }

  function drawIndexed(): number | null {
    const from = shown() ?? -1;
    for (let step = 1; step <= count; step++) {
      const candidate = (from + step) % count;
      if (!failed.has(candidate)) return candidate;
    }
    return null;
  }

  function replayForward(): number | null {
    for (let p = pos + 1; p < history.length; p++) {
      if (failed.has(history[p] as number)) continue;
      pos = p;
      return history[p] as number;
    }
    return null;
  }

  function next(): number {
    if (count === 0) return 0;
    const replayed = replayForward();
    if (replayed !== null) return replayed;
    const drawn = shuffle ? drawShuffled() : drawIndexed();
    if (drawn === null) return shown() ?? 0;
    // A lone preset, or every other one failed: it stays, and is not shown twice in history.
    if (drawn === shown()) return drawn;
    remember(drawn);
    return drawn;
  }

  function previous(): number | null {
    for (let p = pos - 1; p >= 0; p--) {
      if (failed.has(history[p] as number)) continue;
      pos = p;
      return history[p] as number;
    }
    return null;
  }

  function choose(index: number): number {
    const here = shown();
    if (!Number.isInteger(index) || index < 0 || index >= count) return here ?? 0;
    if (index !== here) remember(index);
    return index;
  }

  function setShuffle(on: boolean): void {
    if (on === shuffle) return;
    shuffle = on;
    if (on) restartCycle(shown());
    else order = [];
  }

  function tick(nowMs: number): number | null {
    if (locked || count === 0) return null;
    if (changedAt === null) {
      changedAt = nowMs;
      return null;
    }
    if (nowMs - changedAt < AUTO_ADVANCE_MS) return null;
    changedAt = nowMs;
    const before = shown();
    const chosen = next();
    return chosen === before ? null : chosen;
  }

  const known = o.startName === null ? -1 : o.names.indexOf(o.startName);
  if (count > 0) {
    if (shuffle) restartCycle(known >= 0 && known < count ? known : null);
    if (known >= 0 && known < count) remember(known);
    else next();
  }

  return {
    get current() {
      return shown();
    },
    get shuffle() {
      return shuffle;
    },
    get locked() {
      return locked;
    },
    next,
    previous,
    choose,
    markFailed(index: number) {
      failed.add(index);
    },
    setShuffle,
    setLocked(on: boolean) {
      // Unlocking starts a fresh interval (the next tick anchors it), so a
      // long lock does not advance the moment it ends.
      if (locked && !on) changedAt = null;
      locked = on;
    },
    tick,
    noteChanged(nowMs: number) {
      changedAt = nowMs;
    },
  };
}

export type MilkdropKeyAction = "next" | "hard" | "previous" | "shuffle" | "lock" | "choose";

/** `KeyboardEvent.key` -> what the visualizer does with it. */
export function milkdropKeyAction(key: string): MilkdropKeyAction | null {
  switch (key) {
    case " ":
      return "next";
    case "h":
    case "H":
      return "hard";
    case "Backspace":
      return "previous";
    case "r":
    case "R":
      return "shuffle";
    case "ScrollLock":
      return "lock";
    case "l":
    case "L":
      return "choose";
    default:
      return null;
  }
}

/** A key the Amp cluster heard, with the modifiers that keep it from MilkDrop. */
export interface ClusterKey {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  /** Typing in a field. */
  readonly inText: boolean;
}

/** Routes a key the cluster heard. A window group's keys reach its lead (the
 *  player) whichever member was pressed, so the app says whether the Viz was
 *  the member pressed last (`vizFocused`): only then is MilkDrop asked —
 *  `milkdrop` answers false unless a MilkDrop session is showing — and the
 *  player gets everything MilkDrop leaves. Chords and typing never reach
 *  MilkDrop. True when taken. */
export function routeClusterKey<K extends ClusterKey>(
  key: K,
  vizFocused: boolean,
  milkdrop: (key: string) => boolean,
  player: (key: K) => boolean,
): boolean {
  const plain = !key.ctrl && !key.meta && !key.alt && !key.inText;
  if (vizFocused && plain && milkdrop(key.key)) return true;
  return player(key);
}

export interface ClickArbiterOptions {
  delayMs: number;
  onSingle: () => void;
  /** Schedule `fn` after `ms`; the returned function cancels it. */
  setTimer: (fn: () => void, ms: number) => () => void;
}

export interface ClickArbiter {
  press(clickCount: number): void;
  dispose(): void;
}

/**
 * A press with `clickCount` 1 waits `delayMs` and then fires `onSingle`; a
 * press with 2 or more cancels that wait, so a double click (the caller's own
 * gesture, e.g. full screen) never also counts as a single.
 */
export function createClickArbiter(o: ClickArbiterOptions): ClickArbiter {
  let cancel: (() => void) | null = null;

  function clear(): void {
    cancel?.();
    cancel = null;
  }

  return {
    press(clickCount: number) {
      if (clickCount < 1) return;
      clear();
      if (clickCount >= 2) return;
      cancel = o.setTimer(() => {
        cancel = null;
        o.onSingle();
      }, o.delayMs);
    },
    dispose: clear,
  };
}
