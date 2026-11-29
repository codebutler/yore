// The toolkit's view into a Run (sdk/gui/styled-text.ts): its fields are
// private, so the lowering to renderer state reads them through a resolver
// the class installs when it loads.

import { Run, type StyledContent } from "../styled-text.ts";

export { resolveRun, formatRunValue } from "./run-resolver.ts";

/** Content as one run: a string, a run, or a list of either. */
export function toRun(content: StyledContent): Run {
  if (typeof content === "string") return new Run(content);
  if (content instanceof Run) return content;
  return new Run(...content);
}
