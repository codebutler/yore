import { Box } from "./box.ts";
import { Icon } from "./icon.ts";

export class MenuGlyph extends Box {
  constructor(pxClass: string | null, url?: string) {
    super();
    this.flexNone().w(14).h(14);
    if (pxClass) this.child(new Icon(pxClass.replace(/^px-/, "")).w(14).h(14));
    if (url) this.mask(url);
  }
}
