// mouse-debug.ts — persistent instrumentation for the VM mouse pipeline
// (CLAUDE.md's debugging rule: instrument the whole pipeline, leave it
// in-tree). Flip localStorage["yore.machines.mouseDebug"]="1" and every backend
// narrates its capture decisions — pointer-lock transitions, forwarded
// deltas/abs positions (sampled), buttons, and DROPPED events with the reason
// — prefixed [machines-mouse <engine>], so a "mouse doesn't move" report is
// diagnosable from pasted log lines. The 2026-07 XP report was exactly this
// class: every event was silently dropped because document.pointerLockElement
// retargets to the shadow host (see the isLocked() comments in v86.ts and
// qemu.ts), and nothing in the pipeline said so.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. `localStorage` only exists under lib.dom.d.ts (not the
// webworker lib), so it's read through a minimal structural cast — same
// pattern as js/apps/executor/settings.ts and js/apps/terminal/store.ts.
type MaybeStorage = {
  localStorage?: { getItem(k: string): string | null };
};

export function mouseDbg(engine: string): (...args: unknown[]) => void {
  let on = false;
  try {
    on = (globalThis as MaybeStorage).localStorage?.getItem("yore.machines.mouseDebug") === "1";
  } catch {
    /* storage unavailable — leave the instrumentation off */
  }
  if (!on) return () => {};
  return (...args: unknown[]) => console.log(`[machines-mouse ${engine}]`, ...args);
}
