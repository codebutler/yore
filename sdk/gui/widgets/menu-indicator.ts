import { Box } from "./box.ts";

const RADIO_OFF_ICON = new URL("../../../img/icons/pixelarticons/circle.svg", import.meta.url).href;
const RADIO_ON_ICON = new URL("../../../img/icons/yore/radio-on.svg", import.meta.url).href;
const CHECK_OFF_ICON = new URL("../../../img/icons/pixelarticons/checkbox.svg", import.meta.url)
  .href;
const CHECK_ON_ICON = new URL("../../../img/icons/pixelarticons/checkbox-on.svg", import.meta.url)
  .href;

export class MenuIndicator extends Box {
  constructor(
    private readonly indicatorKind: "radio" | "check",
    current: boolean,
  ) {
    super();
    this.flexNone().w("0.9em").h("0.9em");
    this.setCurrent(current);
  }

  setCurrent(current: boolean): this {
    const url =
      this.indicatorKind === "radio"
        ? current
          ? RADIO_ON_ICON
          : RADIO_OFF_ICON
        : current
          ? CHECK_ON_ICON
          : CHECK_OFF_ICON;
    return this.mask(url).opacity(current ? 1 : this.indicatorKind === "radio" ? 0.35 : 0.45);
  }
}
