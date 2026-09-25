// The toolkit's view into a Run (sdk/gui/styled-text.ts): its fields are
// private, so the lowering to renderer state reads them through a resolver
// the class installs when it loads.

import { Run, type ResolvedRun, type StyledContent } from "../styled-text.ts";

/** Installed once by Run's static block. The resolver lives on this
 *  (hoisted) function, not in a module binding: Run's class body may run
 *  before this module's body when the two load as a cycle. */
export function setRunResolver(resolve: (value: Run) => ResolvedRun): void {
  (setRunResolver as { current?: (value: Run) => ResolvedRun }).current = resolve;
}

/** A run's text and every styled piece of it, resolved. */
export function resolveRun(value: Run): ResolvedRun {
  const resolve = (setRunResolver as { current?: (value: Run) => ResolvedRun }).current;
  if (!resolve) throw new Error("Run has not loaded");
  return resolve(value);
}

/** Content as one run: a string, a run, or a list of either. */
export function toRun(content: StyledContent): Run {
  if (typeof content === "string") return new Run(content);
  if (content instanceof Run) return content;
  return new Run(...(content as readonly (string | Run)[]));
}
