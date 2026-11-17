import type { InteractiveTerminalState } from "../renderer/terminal-surface-contract.ts";

/** Wren records can carry omitted fields as undefined. Only the explicit
 * discriminator opts into shell integration; partial console records remain
 * consoles and let the underlying terminal apply its option defaults. */
export function isInteractiveTerminal(state: object): state is InteractiveTerminalState {
  return "mode" in state && state.mode === "interactive";
}
