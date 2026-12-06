// What a folder view shows in place of a listing when the folder is a
// neighbor host that has nothing to list yet: connecting, needing sign-in,
// unreachable, or connected with nothing shared. Shared by Filer and the file
// picker (both draw folders through folder-view.ts). The words come from the
// host's status (sdk/system/neighbors.ts hostAt); the one action a state
// offers (Connect, Sign In…, Try Again) is the caller's to run.

import type {
  NeighborHostStatus,
  NeighborVolume,
} from "../../sdk/system/neighbors/internal/sources.ts";
import { Box, Button, Icon, Text, foregroundColor, type Widget } from "../../sdk/gui/toolkit.ts";

/** A panel's words and its one action. */
export interface NeighborPanelSpec {
  readonly title: string;
  readonly message: string | null;
  /** The button's label and what it does, or null for none. */
  readonly action: { readonly label: string; readonly run: () => void } | null;
  /** Dims the glyph (a host that is not there). */
  readonly dim: boolean;
  /** What the user can do, in order (the source's steps): a numbered list. */
  readonly steps?: readonly string[];
}

/** The panel for a host's status, or null when the host has a listing to
 *  show (connected). `empty` asks for the connected-with-nothing panel. */
export function neighborPanelSpec(
  host: NeighborHostStatus,
  opts: { empty: boolean; connect: () => void },
): NeighborPanelSpec | null {
  // A source that explains a state itself (a Mac with File Sharing off:
  // what it is and how to turn it on) says so in its own words; the action
  // is to look again.
  if (host.headline && host.state !== "connecting" && host.state !== "connected")
    return {
      title: host.headline,
      message: host.message,
      action: { label: "Try Again", run: opts.connect },
      dim: true,
      steps: host.steps,
    };
  switch (host.state) {
    case "connecting":
      return { title: `Connecting to ${host.name}…`, message: null, action: null, dim: false };
    case "available":
      return {
        title: `${host.name} is not connected.`,
        message: host.message,
        action: { label: "Connect", run: opts.connect },
        dim: false,
      };
    case "needs-sign-in":
      return {
        title: `${host.name} needs you to sign in.`,
        message: host.message,
        action: { label: "Sign In…", run: opts.connect },
        dim: false,
      };
    case "error":
      return {
        title: `${host.name} could not be reached.`,
        message: host.message,
        action: { label: "Try Again", run: opts.connect },
        dim: true,
      };
    case "connected":
      return opts.empty
        ? {
            title: `${host.name} is not sharing anything.`,
            message: null,
            action: null,
            dim: false,
          }
        : null;
  }
}

/** The panel for a session volume that is not mounted. */
export function volumePanelSpec(
  host: NeighborHostStatus,
  volume: NeighborVolume,
  opts: { mount: () => void },
): NeighborPanelSpec {
  return {
    title: `“${volume.name}” on ${host.name} is not mounted.`,
    message: volume.needsPassword ? "It has a password of its own." : null,
    action: { label: "Mount", run: opts.mount },
    dim: true,
  };
}

/** The panel itself: the host's glyph, a line, an optional reason, a button. */
export function neighborStatePanel(host: NeighborHostStatus, spec: NeighborPanelSpec): Widget {
  const panel = new Box()
    .flexCol()
    .items("center")
    .justify("center")
    .grow()
    .minH(0)
    .gap(8)
    .p(24)
    .child(
      new Icon(host.icon, { box: 40, icon: 40, accent: 1 }).opacity(spec.dim ? 0.45 : 1).flexNone(),
    )
    .child(new Text(spec.title).textAlign("center"));
  if (spec.message) {
    panel.child(
      new Text(spec.message).style("caption").foreground(foregroundColor(0.6)).textAlign("center"),
    );
  }
  if (spec.steps?.length) {
    const list = new Box().flexCol().gap(4).mT(4).maxW(420);
    spec.steps.forEach((step, i) =>
      list.child(
        new Text(`${String(i + 1)}. ${step}`).style("caption").foreground(foregroundColor(0.75)),
      ),
    );
    panel.child(list);
  }
  if (spec.action) {
    const { run } = spec.action;
    panel.child(
      new Button(spec.action.label).mT(4).onClick(() => {
        run();
      }),
    );
  }
  return panel;
}
