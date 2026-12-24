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
  messageDialog,
  openFileDialog,
  openFilesDialog,
  promptDialog,
  saveFileDialog,
} from "../../system/dialog.ts";
import { APPS } from "../../system/apps.ts";
import { stat } from "../../system/files.ts";
import { appForScheme } from "../../system/urls.ts";
import { askForSite, shownAddress as wholeAddress } from "../../system/web/internal/ask.ts";
import { placeOf } from "./addresses.ts";

/** Yes or no (a menu: the item's number, -1 for none), and what goes with it. */
export type WebReply = readonly [boolean | number, ...string[]];

export interface AskedBy {
  readonly canvas: Canvas;
  readonly owner: Window | null;
  readonly signal: AbortSignal;
  /** The address of the page that asks. */
  readonly address: string;
}

/** A name a file can have, out of what a server suggested: not a hidden one's,
 *  nor one that reads as another (with its letters turned around, "exe.txt"). */
export function savedName(suggested: string): string {
  const name = suggested
    .replace(/^.*[\\/]/s, "")
    .replace(/[\p{Cc}\p{Bidi_Control}]/gu, "")
    .replace(/^[.\s]+/, "");
  return name || "download";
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
  return there ? [true, path, "replace"] : [true, path];
}

/** How a page's site is named to the user. */
function siteName(address: string): string {
  const place = placeOf(address);
  if (place.kind === "yore") return place.hostname;
  return place.kind === "http" ? new URL(place.url).host : "This page";
}

/** Asked this many times in a row, the user may stop a site's questions. */
const PATIENCE = 3;
/** A question this long after the last answer is not in a row with it. */
const PAUSE_MS = 5000;

/** Keeps a page from asking without end: after a few in a row the user says
 *  whether to go on, and "no" holds for that site until `reset`. */
export function createPatience(now: () => number = Date.now) {
  const sites = new Map<string, { asked: number; answered: number; stopped: boolean }>();
  const siteAt = (address: string) => {
    const place = placeOf(address);
    return place.kind === "yore"
      ? place.pubkey
      : place.kind === "http"
        ? new URL(place.url).origin
        : place.kind;
  };
  return {
    /** Runs `ask` unless the site was stopped, or is now (`goOn` answers). */
    async ask<T>(
      address: string,
      ask: () => Promise<T>,
      goOn: () => Promise<boolean>,
    ): Promise<T | null> {
      const key = siteAt(address);
      const site = sites.get(key) ?? { asked: 0, answered: 0, stopped: false };
      sites.set(key, site);
      if (site.stopped) return null;
      if (now() - site.answered > PAUSE_MS) site.asked = 0;
      if (site.asked >= PATIENCE) {
        site.stopped = !(await goOn());
        if (site.stopped) return null;
        site.asked = 0;
      }
      site.asked++;
      try {
        return await ask();
      } finally {
        site.answered = now();
      }
    },
    /** The user went somewhere: every site may ask again. */
    reset(): void {
      sites.clear();
    },
  };
}
export type Patience = ReturnType<typeof createPatience>;

/** Whether the user lets a page that asks again and again go on. */
export async function mayGoOn({ owner: parent, signal, address }: AskedBy): Promise<boolean> {
  const go = "Keep Asking";
  const answer = await messageDialog(`${siteName(address)} asks one thing after another.`, {
    title: "Let This Page Ask?",
    buttons: ["Stop It", go],
    parent,
    signal,
  });
  return answer === go;
}

/** Who a question says asks, and the name its answer is kept by. */
function asker(address: string): { readonly site: string; readonly who: string } {
  const place = placeOf(address);
  if (place.kind === "http") {
    const { origin, host } = new URL(place.url);
    return { site: origin, who: `A page at ${host}` };
  }
  if (place.kind !== "yore") return { site: "files", who: "A page from your files" };
  const start = place.pubkey.slice(0, 8);
  // A name it gave itself: it cannot end the quotation.
  const name = place.hostname.replace(/["“”„‟«»〝〞〟＂]/g, "");
  const who =
    place.hostname === place.pubkey ? `The site ${start}…` : `The site of “${name}” (${start})`;
  return { site: place.pubkey, who };
}

/** Whether the page may open the app that answers `scheme` with `address`, by
 *  the rules all of Yore's pages have (askForSite); in words why not, "" when
 *  the user just said no. */
export async function mayOpenApp(
  scheme: string,
  address: string,
  { address: page, owner: parent, signal }: AskedBy,
): Promise<true | string> {
  const whole = wholeAddress(address);
  if (whole === null)
    return "This link to an app is too long to be shown whole, so it was not opened.";
  const { site, who } = asker(page);
  const app = APPS[appForScheme(scheme) ?? ""]?.label ?? `“${scheme}:”`;
  const answer = await askForSite(site, {
    title: "Open in app?",
    message: `${who} wants to open ${app} with this address:\n\n${whole}`,
    yes: `Open ${app}`,
    parent,
    signal,
  });
  if (answer === "yes") return true;
  return answer === "refused"
    ? "You said no to this site a moment ago. It may ask again in five minutes."
    : "";
}

/** Asks the user, and resolves with the answer; "no" when `signal` aborts. */
export async function answerQuestion(about: WebQuestion, by: AskedBy): Promise<WebReply> {
  const { owner: parent, signal } = by;
  // What a page says is never taken for Yore's own words. (A sheet shows no
  // title.)
  const says = (message: string) => `${siteName(by.address)} says:\n\n${message}`;
  switch (about.type) {
    case "alert":
      await alertDialog(says(about.message), { parent, signal });
      return [true];
    case "confirm":
      return [await confirmDialog(says(about.message), { parent, signal })];
    case "prompt": {
      const value = await promptDialog(says(about.message), {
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
    case "permission": {
      // A key meant for the page must not allow it: Enter is the first button.
      const allow = "Allow";
      const answer = await messageDialog(
        `${siteName(by.address)} asks to use your ${about.what}.`,
        {
          title: "Allow?",
          buttons: ["Don’t Allow", allow],
          agree: [allow],
          parent,
          signal,
        },
      );
      return [answer === allow];
    }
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
