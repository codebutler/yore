// Retained ShareStatus widget (#950).

import { Style } from "../style.ts";
import { Icon } from "./icon.ts";
import { Text } from "./text.ts";
import { Widget, autoLength, shareColor, warningColor } from "./widget.ts";
import type { WindowDocument } from "../document.ts";

/** What a YoreLink chip says: who shares, where the session is, how many are here. */
export interface ShareStatusInfo {
  /** "host" (this user shares) or "peer" (shared with them). */
  readonly role?: "host" | "peer";
  /** "connecting", "connected" or "disconnected". */
  readonly state?: string;
  /** How many people are in the session, the user included. */
  readonly memberCount?: number;
  /** The host's screen name, once known. */
  readonly hostName?: string;
}

/**
 * The YoreLink chip: while a document is shared, who hosts it and how many are here.
 *
 * Put it in a form's status bar and give it the form's document: it shows
 * while the document is shared, and a click opens the share sheet (who is
 * here, Copy link, Stop).
 *
 * @example
 * ```wren
 * import "gui/status" for ShareStatus
 * var chip = ShareStatus.new()
 * chip.show({"role": "host", "memberCount": 2})
 * chip.clear()
 * ```
 *
 * @wren-control icon=handshake size=120x20 min=40x16 event=Click
 * @wren-category Status
 */
export class ShareStatus extends Widget {
  readonly #label = new Text().style("inline").size(12);

  #document: WindowDocument | null = null;

  /** A YoreLink chip, hidden until something is shared. */
  constructor() {
    super("box");
    this.inlineFlex()
      .gap(5)
      .padY(1)
      .padX(6)
      .mL(autoLength())
      .cursor("pointer")
      .hidden()
      .child(new Icon("handshake").w(14).h(14).ariaHidden())
      .child(this.#label);
  }

  /**
   * Follows `document`'s sharing: shown while it is shared, hidden when it is
   * not, and a click opens its share sheet.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Window
   * import "gui/status" for ShareStatus
   * class Jot is Window {
   *   showShare(chip) { chip.document(document) }
   * }
   * System.print(Jot is Class) //> true
   * ```
   */
  document(document: WindowDocument): this {
    const first = this.#document === null;
    this.#document = document;
    const follow = () => {
      if (this.#document !== document) return;
      const s = document.shareState;
      if (!s.sharing) this.clear();
      else
        this.show({
          role: s.role === "peer" ? "peer" : "host",
          state: s.state,
          memberCount: s.memberCount,
          hostName: s.hostName,
        });
    };
    document.onShareChange(follow);
    if (first) this.onClick(() => this.#document?.showShareInfo());
    follow();
    return this;
  }

  /** Shows the chip for a session as `info` describes it. */
  show(info: ShareStatusInfo): this {
    const { role = "host", state = "connected", memberCount = 1, hostName = "" } = info;
    const here = memberCount > 1 ? ` · ${String(memberCount)} here` : "";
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
    this.#label.text(text);
    this.hidden(false)
      .paintForeground(color)
      .paintBackground(background)
      .border(border)
      .paint({
        typography: { ...this.state.paint.typography, italic: connecting },
      })
      .paintState("hover", new Style().background(hover));
    return this;
  }

  /** Hides the chip (nothing is shared). */
  clear(): this {
    return this.hidden();
  }
}
