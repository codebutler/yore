// The form's window chrome — pure, bun-tested. One mapping from the form's
// VB6 frame properties to the toolkit's closed frame description, read by
// the designer (the WindowFramePreview around the form) and the run window's
// mount, so the two frames cannot disagree.

import {
  windowFrameFlags,
  type WindowFrameFlags,
  type WindowFrameLook,
} from "../../../sdk/gui/toolkit.ts";
import type { FormSpec } from "./form-model.ts";

type FormChrome = Pick<
  FormSpec,
  "caption" | "borderStyle" | "controlBox" | "minButton" | "maxButton"
>;

/** ControlBox off takes every titlebar button away, as in VB6; MinButton and
 *  MaxButton then pick among what the border allows. A form with menu items
 *  (`hasMenu`) shows the titlebar menu's chevron: pc puts an app's menu in
 *  its titlebar, never in a menubar. */
export function formFrameLook(form: FormChrome, hasMenu = false): WindowFrameLook {
  return {
    ...(hasMenu ? { titleMenu: true } : {}),
    title: form.caption,
    border: form.borderStyle,
    close: form.controlBox,
    minimize: form.controlBox && form.minButton,
    maximize: form.controlBox && form.maxButton,
    collapse: form.controlBox,
  };
}

/** The frame flags the run window mounts with. */
export function formFrameFlags(form: FormChrome): WindowFrameFlags {
  return windowFrameFlags(formFrameLook(form));
}
