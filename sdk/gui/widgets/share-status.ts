// Retained ShareStatus widget (#950).

import { RBox } from "./box.ts";
import { RIcon } from "./icon.ts";
import { RSpan } from "./span.ts";
import { autoLength, rShare, rWarning } from "./widget.ts";

export interface RShareStatusInfo {
  readonly role?: "host" | "peer";
  readonly state?: string;
  readonly memberCount?: number;
  readonly hostName?: string;
}

export type ShareStatusInfo = RShareStatusInfo;

export class RShareStatus extends RBox {
  readonly labelWidget = new RSpan().size(12);

  constructor() {
    super();
    this.inlineFlex()
      .gap(5)
      .padY(1)
      .padX(6)
      .mL(autoLength())
      .cursor("pointer")
      .hidden()
      .child(new RIcon("handshake").w(14).h(14).ariaHidden())
      .child(this.labelWidget);
  }

  show(info: RShareStatusInfo): this {
    const { role = "host", state = "connected", memberCount = 1, hostName = "" } = info;
    const here = memberCount > 1 ? ` · ${memberCount} here` : "";
    const text =
      role === "host"
        ? `YoreLink${here}`
        : state === "connecting"
          ? "Connecting…"
          : state === "connected"
            ? (hostName ? `hosted by ${hostName} ✓` : "Connected") + here
            : "Disconnected";
    const disconnected = role === "peer" && state === "disconnected";
    const connecting = role === "peer" && state === "connecting";
    const color = disconnected ? rWarning() : connecting ? rShare(0.7) : rShare();
    const background = disconnected ? rWarning(0.15) : connecting ? rShare(0.08) : rShare(0.15);
    const border = disconnected ? rWarning(0.45) : connecting ? rShare(0.25) : rShare(0.45);
    const hover = disconnected ? rWarning(0.25) : rShare(0.25);
    this.labelWidget.text(text);
    this.hidden(false)
      .color(color)
      .bg(background)
      .border(border)
      .paint({
        typography: { ...this.state.paint.typography, italic: connecting },
      })
      .hover((style) => style.bg(hover));
    return this;
  }

  clear(): this {
    return this.hidden();
  }
}
