// Run installs these hooks from its static block. Keep this leaf free of
// runtime imports: it must finish evaluating before Run's class body, even
// when styled-text and its internal consumers load through a cycle.
import type { Run, ResolvedRun, RunFormat } from "../styled-text.ts";

let resolver: ((value: Run) => ResolvedRun) | null = null;
let formatter: ((value: Run, format: RunFormat) => Run) | null = null;

/** Installed by Run's static block. */
export function setRunResolver(resolve: (value: Run) => ResolvedRun): void {
  resolver = resolve;
}

/** A run's text and every styled piece of it, resolved. */
export function resolveRun(value: Run): ResolvedRun {
  if (!resolver) throw new Error("Run has not loaded");
  return resolver(value);
}

/** Internal codec hook: retain formats that have no fluent Run shorthand. */
export function setRunFormatter(format: (value: Run, format: RunFormat) => Run): void {
  formatter = format;
}

export function formatRunValue(value: Run, format: RunFormat): Run {
  if (!formatter) throw new Error("Run has not loaded");
  return formatter(value, format);
}
