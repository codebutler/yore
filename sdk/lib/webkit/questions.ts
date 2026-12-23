// What a web page asks the user (WebQuestion), in Yore's own dialogs and
// menus. Loaded when the first page asks something.
import { Box, Input, Menu, Text, type Canvas, type Window } from "../../gui/toolkit.ts";
import { environmentOf } from "../../gui/environment.ts";
import { openMenu } from "../../gui/menu.ts";
import type { WebQuestion } from "../../platform/native/linux/webkit/engine.ts";
import {
  alertDialog,
  confirmDialog,
  customDialog,
  openFileDialog,
  openFilesDialog,
  promptDialog,
  saveFileDialog,
} from "../../system/dialog.ts";
import { stat } from "../../system/files.ts";

/** Yes or no (a menu: the item's number, -1 for none), and what goes with it. */
export type WebReply = readonly [boolean | number, ...string[]];

export interface AskedBy {
  readonly canvas: Canvas;
  readonly owner: Window | null;
  readonly signal: AbortSignal;
}

/** A name a file can have, out of what a server suggested. */
export function savedName(suggested: string): string {
  const name = Array.from(suggested.replace(/^.*[\\/]/, ""))
    .filter((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127)
    .join("");
  return name && name !== "." && name !== ".." ? name : "download";
}

async function chooseFrom(
  about: Extract<WebQuestion, { type: "menu" }>,
  { canvas, signal }: AskedBy,
): Promise<WebReply> {
  const { left, top } = canvas.measure();
  const { x, y, width, height } = about.at;
  return new Promise((resolve) => {
    let chosen = -1;
    const menu = new Menu().replaceItems(
      about.items.map((item, index) =>
        item.heading
          ? new Menu(item.label).header()
          : new Menu(item.label)
              .enabled(!item.disabled)
              .indicator("radio")
              .checked(item.selected)
              .onClick(() => {
                chosen = index;
              }),
      ),
    );
    const opened = openMenu(
      {
        menu,
        anchor: {
          left: left + x,
          top: top + y,
          right: left + x + width,
          bottom: top + y + height,
        },
        matchWidth: true,
        // A choice closes the menu, and is heard after that.
        onClose: () => {
          queueMicrotask(() => {
            resolve([chosen]);
          });
        },
      },
      environmentOf(canvas),
    );
    signal.addEventListener("abort", () => {
      opened.close();
    });
  });
}

async function password(
  about: Extract<WebQuestion, { type: "password" }>,
  { owner: parent, signal }: AskedBy,
): Promise<WebReply> {
  const user = new Input().placeholder("Name").w("100%");
  const secret = new Input().type("password").placeholder("Password").w("100%");
  const what = about.realm ? `${about.host} (“${about.realm}”)` : about.host;
  const body = new Box()
    .flexCol()
    .gap(8)
    .child(
      new Text(
        about.again
          ? `${what} did not take that name and password.`
          : `${what} asks for a name and password.`,
      ),
    )
    .child(user)
    .child(secret);
  const yes = await customDialog({ title: "Log In", body, parent, signal }).result();
  return yes ? [true, user.getValue(), secret.getValue()] : [false];
}

async function files(
  about: Extract<WebQuestion, { type: "files" }>,
  { owner: parent, signal }: AskedBy,
): Promise<WebReply> {
  const options = {
    title: "Choose File",
    okLabel: "Choose",
    ...(about.accept.length ? { fileAccept: about.accept.join(",") } : {}),
    parent,
    signal,
  };
  if (about.multiple) {
    const paths = await openFilesDialog(options);
    return paths?.length ? [true, ...paths] : [false];
  }
  const path = await openFileDialog(options);
  return path ? [true, path] : [false];
}

async function save(
  about: Extract<WebQuestion, { type: "save" }>,
  { owner: parent, signal }: AskedBy,
): Promise<WebReply> {
  const path = await saveFileDialog({
    name: savedName(about.name),
    title: "Save As",
    parent,
    signal,
  });
  if (!path) return [false];
  const there = await stat(path);
  if (there?.type === "folder") {
    await alertDialog("A folder already has that name.", { title: "Save As", parent, signal });
    return [false];
  }
  if (
    there &&
    !(await confirmDialog(`Replace “${String(there.name)}”?`, {
      title: "Replace File",
      okLabel: "Replace",
      parent,
      signal,
    }))
  )
    return [false];
  return [true, path];
}

/** Asks the user, and resolves with the answer; "no" when `signal` aborts. */
export async function answerQuestion(about: WebQuestion, by: AskedBy): Promise<WebReply> {
  const { owner: parent, signal } = by;
  switch (about.type) {
    case "alert":
      await alertDialog(about.message, { parent, signal });
      return [true];
    case "confirm":
      return [await confirmDialog(about.message, { parent, signal })];
    case "prompt": {
      const value = await promptDialog(about.message, {
        defaultValue: about.text,
        trim: false,
        parent,
        signal,
      });
      return value === null ? [false] : [true, value];
    }
    case "leave":
      return [
        await confirmDialog("What you entered on this page may be lost.", {
          title: "Leave Page?",
          okLabel: "Leave",
          cancelLabel: "Stay",
          parent,
          signal,
        }),
      ];
    case "permission":
      return [
        await confirmDialog(`Let this page use your ${about.what}?`, {
          title: "Allow?",
          okLabel: "Allow",
          cancelLabel: "Don’t Allow",
          parent,
          signal,
        }),
      ];
    case "password":
      return password(about, by);
    case "files":
      return files(about, by);
    case "menu":
      return chooseFrom(about, by);
    case "save":
      return save(about, by);
  }
}
