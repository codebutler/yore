import { describe, expect, test } from "bun:test";
import {
  AUTO_ADVANCE_MS,
  DOUBLE_CLICK_MS,
  createClickArbiter,
  createPresetPlaylist,
  milkdropKeyAction,
  routeClusterKey,
} from "./milkdrop-playlist.ts";

/** mulberry32: a small seeded generator so shuffles are reproducible. */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function names(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `preset-${i}`);
}

function make(
  over: Partial<Parameters<typeof createPresetPlaylist>[0]> = {},
): ReturnType<typeof createPresetPlaylist> {
  return createPresetPlaylist({
    count: 5,
    names: names(5),
    shuffle: false,
    locked: false,
    startName: null,
    random: seeded(7),
    ...over,
  });
}

describe("preset playlist", () => {
  test("constants", () => {
    expect(AUTO_ADVANCE_MS).toBe(15000);
    expect(DOUBLE_CLICK_MS).toBe(300);
  });

  test("shuffle visits every preset once per cycle", () => {
    for (const seed of [1, 2, 3, 99]) {
      const p = make({ count: 8, names: names(8), shuffle: true, random: seeded(seed) });
      const seen = [p.current as number];
      for (let i = 0; i < 7; i++) seen.push(p.next());
      expect(new Set(seen).size).toBe(8);
      // A second cycle is again a full permutation.
      const second = [];
      for (let i = 0; i < 8; i++) second.push(p.next());
      expect(new Set(second).size).toBe(8);
    }
  });

  test("shuffle does not repeat the just-played preset across a reshuffle", () => {
    for (let seed = 1; seed < 40; seed++) {
      const p = make({ count: 3, names: names(3), shuffle: true, random: seeded(seed) });
      let last = p.current as number;
      for (let i = 0; i < 30; i++) {
        const n = p.next();
        expect(n).not.toBe(last);
        last = n;
      }
    }
  });

  test("index order when shuffle off", () => {
    const p = make();
    expect(p.current).toBe(0);
    expect([p.next(), p.next(), p.next(), p.next(), p.next()]).toEqual([1, 2, 3, 4, 0]);
  });

  test("toggling shuffle off continues in index order from the current preset", () => {
    const p = make({ shuffle: true });
    const at = p.next();
    p.setShuffle(false);
    expect(p.shuffle).toBe(false);
    expect(p.next()).toBe((at + 1) % 5);
  });

  test("toggling shuffle on does not immediately repeat the current preset", () => {
    const p = make();
    p.next();
    p.setShuffle(true);
    expect(p.shuffle).toBe(true);
    const seen = [p.current as number];
    for (let i = 0; i < 4; i++) seen.push(p.next());
    expect(new Set(seen).size).toBe(5);
  });

  test("previous walks history", () => {
    const p = make();
    p.next();
    p.next();
    p.next();
    expect(p.current).toBe(3);
    expect(p.previous()).toBe(2);
    expect(p.current).toBe(2);
    expect(p.previous()).toBe(1);
    expect(p.previous()).toBe(0);
  });

  test("previous at start is null", () => {
    const p = make();
    expect(p.previous()).toBeNull();
    expect(p.current).toBe(0);
    p.next();
    expect(p.previous()).toBe(0);
    expect(p.previous()).toBeNull();
    expect(p.current).toBe(0);
  });

  test("previous follows what was shown, not the shuffle order", () => {
    const p = make({ shuffle: true });
    const shown = [p.current as number, p.next(), p.next(), p.next()];
    expect(p.previous()).toBe(shown[2]);
    expect(p.previous()).toBe(shown[1]);
  });

  test("next after going back replays history before drawing new presets", () => {
    const p = make();
    p.next();
    p.next();
    p.previous();
    p.previous();
    expect(p.current).toBe(0);
    expect(p.next()).toBe(1);
    expect(p.next()).toBe(2);
    expect(p.next()).toBe(3);
  });

  test("choose jumps there and joins history", () => {
    const p = make();
    expect(p.choose(3)).toBe(3);
    expect(p.current).toBe(3);
    expect(p.previous()).toBe(0);
    expect(p.next()).toBe(3);
    expect(p.next()).toBe(4);
  });

  test("choose ignores out-of-range indices", () => {
    const p = make();
    expect(p.choose(99)).toBe(0);
    expect(p.current).toBe(0);
  });

  test("next skips failed", () => {
    const p = make();
    p.markFailed(1);
    p.markFailed(2);
    expect(p.next()).toBe(3);
  });

  test("shuffle next skips failed", () => {
    const p = make({ shuffle: true });
    p.markFailed(0);
    p.markFailed(1);
    p.markFailed(2);
    const seen = new Set<number>();
    for (let i = 0; i < 20; i++) seen.add(p.next());
    expect([...seen].sort()).toEqual([3, 4]);
  });

  test("all failed terminates and stays put", () => {
    const p = make({ count: 3, names: names(3) });
    for (let i = 0; i < 3; i++) p.markFailed(i);
    expect(p.next()).toBe(0);
    const s = make({ count: 3, names: names(3), shuffle: true });
    for (let i = 0; i < 3; i++) s.markFailed(i);
    expect(s.next()).toBe(s.current as number);
  });

  test("a lone preset is not remembered again", () => {
    for (const shuffle of [false, true]) {
      const p = make({ count: 1, names: names(1), shuffle });
      expect(p.current).toBe(0);
      expect(p.next()).toBe(0);
      expect(p.next()).toBe(0);
      expect(p.previous()).toBeNull();
    }
  });

  test("when every other preset failed, next stays without a history entry", () => {
    for (const shuffle of [false, true]) {
      const p = make({ count: 3, names: names(3), shuffle });
      const here = p.current as number;
      for (let i = 0; i < 3; i++) if (i !== here) p.markFailed(i);
      expect(p.next()).toBe(here);
      expect(p.previous()).toBeNull();
    }
  });

  test("tick advances after 15000", () => {
    const p = make();
    p.noteChanged(1000);
    expect(p.tick(1000 + AUTO_ADVANCE_MS - 1)).toBeNull();
    expect(p.tick(1000 + AUTO_ADVANCE_MS)).toBe(1);
    expect(p.current).toBe(1);
  });

  test("tick does not double-fire for one interval", () => {
    const p = make();
    p.noteChanged(0);
    expect(p.tick(AUTO_ADVANCE_MS)).toBe(1);
    expect(p.tick(AUTO_ADVANCE_MS + 1)).toBeNull();
    p.noteChanged(AUTO_ADVANCE_MS + 5);
    expect(p.tick(AUTO_ADVANCE_MS * 2 + 5)).toBe(2);
  });

  test("a change restarts the auto-advance clock", () => {
    const p = make();
    p.noteChanged(0);
    p.noteChanged(10000);
    expect(p.tick(AUTO_ADVANCE_MS)).toBeNull();
    expect(p.tick(10000 + AUTO_ADVANCE_MS)).toBe(1);
  });

  test("tick returns null while locked", () => {
    const p = make({ locked: true });
    p.noteChanged(0);
    expect(p.locked).toBe(true);
    expect(p.tick(AUTO_ADVANCE_MS * 10)).toBeNull();
    p.setLocked(false);
    expect(p.locked).toBe(false);
    expect(p.tick(AUTO_ADVANCE_MS * 10)).toBeNull();
  });

  test("unlocking restarts the auto-advance clock", () => {
    const p = make({ locked: true });
    p.noteChanged(0);
    p.tick(AUTO_ADVANCE_MS * 10);
    p.setLocked(false);
    // A full interval from the first tick after unlocking, not at once.
    expect(p.tick(AUTO_ADVANCE_MS * 10)).toBeNull();
    expect(p.tick(AUTO_ADVANCE_MS * 11 - 1)).toBeNull();
    expect(p.tick(AUTO_ADVANCE_MS * 11)).toBe(1);
  });

  test("restore known name starts there", () => {
    const p = make({ startName: "preset-3" });
    expect(p.current).toBe(3);
    expect(p.next()).toBe(4);
    const s = make({ startName: "preset-3", shuffle: true });
    expect(s.current).toBe(3);
    const seen = [3, s.next(), s.next(), s.next(), s.next()];
    expect(new Set(seen).size).toBe(5);
  });

  test("restore unknown name picks from shuffle", () => {
    const rnd = seeded(5);
    const p = make({ startName: "gone", shuffle: true, random: rnd });
    expect(p.current).not.toBeNull();
    expect(p.current as number).toBeGreaterThanOrEqual(0);
    expect(p.current as number).toBeLessThan(5);
    const reference = make({ shuffle: true, random: seeded(5) });
    expect(p.current).toBe(reference.current);
  });

  test("restore unknown name without shuffle starts at the first preset", () => {
    expect(make({ startName: "gone" }).current).toBe(0);
  });

  test("empty library has no current and does not loop", () => {
    const p = make({ count: 0, names: [], shuffle: true });
    expect(p.current).toBeNull();
    expect(p.next()).toBe(0);
    expect(p.previous()).toBeNull();
    p.noteChanged(0);
    expect(p.tick(AUTO_ADVANCE_MS)).toBeNull();
  });
});

describe("milkdropKeyAction", () => {
  test("key table", () => {
    expect(milkdropKeyAction(" ")).toBe("next");
    expect(milkdropKeyAction("h")).toBe("hard");
    expect(milkdropKeyAction("H")).toBe("hard");
    expect(milkdropKeyAction("Backspace")).toBe("previous");
    expect(milkdropKeyAction("r")).toBe("shuffle");
    expect(milkdropKeyAction("R")).toBe("shuffle");
    expect(milkdropKeyAction("ScrollLock")).toBe("lock");
    expect(milkdropKeyAction("l")).toBe("choose");
    expect(milkdropKeyAction("L")).toBe("choose");
  });

  test("other keys are ignored", () => {
    for (const key of ["a", "Enter", "Escape", "ArrowRight", "", "Shift"]) {
      expect(milkdropKeyAction(key)).toBeNull();
    }
  });
});

describe("click arbiter", () => {
  function harness() {
    const timers: { fn: () => void; ms: number; cancelled: boolean }[] = [];
    let singles = 0;
    const arbiter = createClickArbiter({
      delayMs: DOUBLE_CLICK_MS,
      onSingle: () => {
        singles++;
      },
      setTimer: (fn, ms) => {
        const t = { fn, ms, cancelled: false };
        timers.push(t);
        return () => {
          t.cancelled = true;
        };
      },
    });
    const fire = () => {
      for (const t of timers) {
        if (t.cancelled) continue;
        t.cancelled = true;
        t.fn();
      }
    };
    return { arbiter, timers, fire, singles: () => singles };
  }

  test("single click fires after 300ms", () => {
    const h = harness();
    h.arbiter.press(1);
    expect(h.timers).toHaveLength(1);
    expect(h.timers[0]?.ms).toBe(300);
    expect(h.singles()).toBe(0);
    h.fire();
    expect(h.singles()).toBe(1);
  });

  test("double click cancels the pending single", () => {
    const h = harness();
    h.arbiter.press(1);
    h.arbiter.press(2);
    expect(h.timers[0]?.cancelled).toBe(true);
    h.fire();
    expect(h.singles()).toBe(0);
  });

  test("dispose cancels the pending single", () => {
    const h = harness();
    h.arbiter.press(1);
    h.arbiter.dispose();
    h.fire();
    expect(h.singles()).toBe(0);
  });

  test("a second lone click after the first fired is another single", () => {
    const h = harness();
    h.arbiter.press(1);
    h.fire();
    h.arbiter.press(1);
    h.fire();
    expect(h.singles()).toBe(2);
  });
});

describe("routeClusterKey", () => {
  const key = (
    k: string,
    mods: Partial<Record<"ctrl" | "meta" | "alt" | "inText", boolean>> = {},
  ) => ({
    key: k,
    ctrl: false,
    meta: false,
    alt: false,
    inText: false,
    ...mods,
  });

  // The cluster's keys reach its group lead whichever member was pressed, so
  // MilkDrop's preset keys must be asked first there or Space pauses instead.
  test("MilkDrop takes its keys before the player", () => {
    const player: string[] = [];
    const taken = routeClusterKey(
      key(" "),
      (k) => k === " ",
      (e) => (player.push(e.key), true),
    );
    expect(taken).toBe(true);
    expect(player).toEqual([]);
  });

  test("the player hears what MilkDrop leaves", () => {
    const player: string[] = [];
    expect(
      routeClusterKey(
        key(" "),
        () => false,
        (e) => (player.push(e.key), true),
      ),
    ).toBe(true);
    expect(
      routeClusterKey(
        key("q"),
        () => false,
        () => false,
      ),
    ).toBe(false);
    expect(player).toEqual([" "]);
  });

  test("chords and typing never reach MilkDrop", () => {
    const asked: string[] = [];
    const milkdrop = (k: string) => (asked.push(k), true);
    for (const mods of [{ ctrl: true }, { meta: true }, { alt: true }, { inText: true }])
      routeClusterKey(key("h", mods), milkdrop, () => false);
    expect(asked).toEqual([]);
  });
});
