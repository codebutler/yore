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
export function mouseDbg(engine: string): (...args: unknown[]) => void {
  let on = false;
  try {
    on = localStorage.getItem("yore.machines.mouseDebug") === "1";
  } catch {
    /* storage unavailable — leave the instrumentation off */
  }
  if (!on) return () => {};
  return (...args: unknown[]) => console.log(`[machines-mouse ${engine}]`, ...args);
}
