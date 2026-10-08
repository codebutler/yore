import type {
  TerminalConsoleState,
  InteractiveTerminalState,
  TerminalSurfaceState,
} from "../renderer/terminal-surface-contract.ts";

/** Wren records can carry omitted fields as undefined. Only the explicit
 * discriminator opts into shell integration; partial console records remain
 * consoles and let the underlying terminal apply its option defaults. */
export function isInteractiveTerminal(
  state: TerminalSurfaceState | Partial<TerminalConsoleState>,
): state is InteractiveTerminalState {
  return "mode" in state && state.mode === "interactive";
}
