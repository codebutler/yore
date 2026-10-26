// The form's window chrome — pure, bun-tested. One mapping from the form's
// window switches to the toolkit's closed frame description, read by the
// designer (the WindowFramePreview around the form) and the run window's
// mount, so the two frames cannot disagree.

import {
  windowFrameFlags,
  type WindowFrameFlags,
  type WindowFrameLook,
} from "../../gui/toolkit.ts";
import type { FormSpec } from "./form-model.ts";

type FormChrome = Pick<
  FormSpec,
  "text" | "resizable" | "titlebar" | "closable" | "minimizable" | "maximizable" | "utility"
>;

/** Each switch does what it says. Without a titlebar there is no frame to
 *  put buttons or resize edges on, so the others do nothing; only a
 *  resizable window can be maximized. The roll-up button goes with the
 *  titlebar (no switch of its own). A form with menu items (`hasMenu`) has
 *  its title's press reported to the designer's picture (`onTitlePress`);
 *  on the real window the title opens the Command Palette, which lists the
 *  form's menu items: pc puts an app's menu behind its title, never in a
 *  menubar. */
export function formFrameLook(form: FormChrome, hasMenu = false): WindowFrameLook {
  const titled = form.titlebar;
  return {
    ...(hasMenu ? { titleMenu: true } : {}),
    title: form.text,
    border: !titled ? "none" : form.utility ? "tool" : form.resizable ? "sizable" : "fixed",
    close: titled && form.closable,
    minimize: titled && form.minimizable,
    maximize: titled && form.resizable && form.maximizable,
    collapse: titled,
  };
}

/** The frame flags the run window mounts with. */
export function formFrameFlags(form: FormChrome): WindowFrameFlags {
  return windowFrameFlags(formFrameLook(form));
}
