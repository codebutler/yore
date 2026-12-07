// mouse-debug.ts — persistent instrumentation for the VM mouse pipeline (and
// the audio pipeline's flag, audioDbg/audioDebugOn, below)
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
import { readLocalStorage } from "../../../sdk/system/prefs/storage.ts";

/** Whether localStorage["yore.machines.audioDebug"] is "1" (the audio
 *  pipeline's trace; a worker cannot read it, so the host passes it on). */
export function audioDebugOn(): boolean {
  return readLocalStorage("yore.machines.audioDebug") === "1";
}

/** The audio pipeline's logger, prefixed [machines-audio] (v86) or
 *  [machines-audio <engine>]; null while the flag is off. */
export function audioDbg(engine?: string): ((...args: unknown[]) => void) | null {
  if (!audioDebugOn()) return null;
  const prefix = engine ? `[machines-audio ${engine}]` : "[machines-audio]";
  return (...args: unknown[]) => {
    console.log(prefix, ...args);
  };
}

export function mouseDbg(engine: string): (...args: unknown[]) => void {
  const on = readLocalStorage("yore.machines.mouseDebug") === "1";
  if (!on) return () => {};
  return (...args: unknown[]) => {
    console.log(`[machines-mouse ${engine}]`, ...args);
  };
}
