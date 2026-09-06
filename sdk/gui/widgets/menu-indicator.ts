import { Icon } from "./icon.ts";

export class MenuIndicator extends Icon {
  constructor(
    private readonly indicatorKind: "radio" | "check",
    current: boolean,
  ) {
    super(indicatorName(indicatorKind, current));
    this.flexNone().w("0.9em").h("0.9em");
    this.setCurrent(current);
  }

  setCurrent(current: boolean): this {
    return this.name(indicatorName(this.indicatorKind, current)).opacity(
      current ? 1 : this.indicatorKind === "radio" ? 0.35 : 0.45,
    );
  }
}

function indicatorName(kind: "radio" | "check", current: boolean): string {
  if (kind === "radio") return current ? "radio-on" : "circle";
  return current ? "checkbox-on" : "checkbox";
}
