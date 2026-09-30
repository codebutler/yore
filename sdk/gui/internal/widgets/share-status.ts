// Retained ShareStatus widget (#950).

import { Style } from "../style.ts";
import { Box } from "./box.ts";
import { Icon } from "./icon.ts";
import { Span } from "./span.ts";
import { autoLength, shareColor, warningColor } from "./widget.ts";

export interface ShareStatusInfo {
  readonly role?: "host" | "peer";
  readonly state?: string;
  readonly memberCount?: number;
  readonly hostName?: string;
}

export class ShareStatus extends Box {
  readonly labelWidget = new Span().size(12);

  constructor() {
    super();
    this.inlineFlex()
      .gap(5)
      .padY(1)
      .padX(6)
      .mL(autoLength())
      .cursor("pointer")
      .hidden()
      .child(new Icon("handshake").w(14).h(14).ariaHidden())
      .child(this.labelWidget);
  }

  show(info: ShareStatusInfo): this {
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
    const color = disconnected ? warningColor() : connecting ? shareColor(0.7) : shareColor();
    const background = disconnected
      ? warningColor(0.15)
      : connecting
        ? shareColor(0.08)
        : shareColor(0.15);
    const border = disconnected
      ? warningColor(0.45)
      : connecting
        ? shareColor(0.25)
        : shareColor(0.45);
    const hover = disconnected ? warningColor(0.25) : shareColor(0.25);
    this.labelWidget.text(text);
    this.hidden(false)
      .paintForeground(color)
      .paintBackground(background)
      .border(border)
      .paint({
        typography: { ...this.state.paint.typography, italic: connecting },
      })
      .hover(new Style().background(hover));
    return this;
  }

  clear(): this {
    return this.hidden();
  }
}
