// Keys a window saw go down and not yet come up. When it stops being the
// active one, or the page loses focus, the real release goes elsewhere (to
// the window clicked, or nowhere), so a game would keep the key held for
// ever: a window that asks (`Window.releaseKeysWhenInactive`) releases them
// instead, a KeyUp for each — what SDL does when a window loses the
// keyboard. Pure.

/** The part of a key stroke this needs: everything else rides along. */
interface Stroke {
  readonly kind: "up" | "down";
  readonly key: string;
  readonly code: string;
  readonly repeat?: boolean;
}

export interface HeldKeys<F, S extends Stroke = Stroke> {
  /** A key stroke the form heard, and the control it came up through. */
  note(sample: S, from: F): void;
  /** Every key still held, as its release (`kind` "up"), and forgets them. */
  release(): { sample: S; from: F }[];
}

export function createHeldKeys<F, S extends Stroke = Stroke>(): HeldKeys<F, S> {
  const held = new Map<string, { sample: S; from: F }>();
  return {
    note(sample, from) {
      const id = sample.code || sample.key;
      if (sample.kind === "up") held.delete(id);
      else if (!held.has(id)) held.set(id, { sample, from });
    },
    release() {
      const out = [...held.values()].map(({ sample, from }) => ({
        sample: { ...sample, kind: "up" as const, repeat: false },
        from,
      }));
      held.clear();
      return out;
    },
  };
}
