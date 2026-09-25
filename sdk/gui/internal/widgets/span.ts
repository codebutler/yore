// Retained Span widget (#950).

import { InlineText } from "./label.ts";
import type { Run } from "../../styled-text.ts";

export class Span extends InlineText {
  constructor(...parts: readonly (string | Run)[]) {
    super(...parts);
  }
}
