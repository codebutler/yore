// Nested gates use this exit code when their own compiler was signal-killed.
// Keep it distinct from ordinary TypeScript diagnostics (exit 1 or 2).
export const NESTED_COMPILER_SIGNAL_EXIT_CODE = 86;

/** @param {{ code: number, signal: string | null }} result */
export function shouldRetryHeavyResult(result) {
  return Boolean(result.signal) || result.code === NESTED_COMPILER_SIGNAL_EXIT_CODE;
}
