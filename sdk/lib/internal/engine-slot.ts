// Which engine a program's sessions run on. A desktop in a browser, and the
// ones that are the same, have it as WebAssembly; the Linux desktop has the
// real one, in a process of its own. Each platform's root says which
// (shell/platforms/engines/, shell/platforms/linux-app/services/), and only
// that one is in the program.
import type { OptionalPackageName } from "../../system/optional-packages.ts";

/** An engine, and what of the system's software it stands on. */
export interface Engine<Start> {
  readonly start: Start;
  /** The packages that something named `what` (a core) needs. */
  readonly packages?: (what: string) => readonly OptionalPackageName[];
}

export interface EngineSlot<Start> {
  /** Says which engine it is; it is loaded when it is first wanted. */
  bind(load: () => Promise<Engine<Start>>): () => void;
  load(): Promise<Engine<Start>>;
}

export function engineSlot<Start>(label: string): EngineSlot<Start> {
  let bound: (() => Promise<Engine<Start>>) | null = null;
  return {
    bind(load) {
      if (bound) throw new Error(`${label} has an engine already`);
      bound = load;
      return () => {
        if (bound === load) bound = null;
      };
    },
    async load() {
      if (!bound) throw new Error(`${label} is not available here: it has no engine`);
      return bound();
    },
  };
}
