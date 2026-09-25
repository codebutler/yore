// Retained Bold widget (#950).

import { InlineText } from "./inline-text.ts";
import type { Run } from "../../styled-text.ts";

export class Bold extends InlineText {
  constructor(...parts: readonly (string | Run)[]) {
    super(...parts);
    this.weight("bold");
  }
}
