/** Reject outstanding worker commands immediately when the engine stops. */
export function rejectPendingCommands(
  commands: Map<number, { reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>,
  error: Error,
): void {
  for (const pending of commands.values()) {
    clearTimeout(pending.timer);
    pending.reject(error);
  }
  commands.clear();
}
