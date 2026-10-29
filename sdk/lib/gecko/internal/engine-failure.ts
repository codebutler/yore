/** Boot errors reject start with their cause; only a running engine can stop. */
export function routeEngineFailure(
  engineUp: boolean,
  detail: string,
  rejectStart: (error: Error) => void,
  stopEngine: (detail: string) => void,
): void {
  if (engineUp) stopEngine(detail);
  else rejectStart(new Error(detail));
}
