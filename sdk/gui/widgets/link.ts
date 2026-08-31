// Retained Link widget (#950).

import { RWidget, rAccent } from "./widget.ts";

/** An external link. The renderer owns target/rel lowering. */
export class RLink extends RWidget {
  constructor(href: string, text: string, options: { accented?: boolean } = {}) {
    super("link", "link");
    this.content({ text, externalHref: href }).semantics({ role: "link" });
    if (options.accented) this.color(rAccent());
  }
}
