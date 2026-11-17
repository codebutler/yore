// avatar.ts — an author's picture, shared by the main window and the compose
// window: a square pixel identicon (instant, offline), upgraded to the
// author's uploaded avatar once their profile carries one. Call it inside a
// view (it registers its effect's cleanup with the view's owner).

import { Image, foregroundColor as fg } from "../../sdk/gui/toolkit.ts";
import { computed, effect, signal } from "../../sdk/std/signal.ts";
import { onCleanup } from "../../sdk/gui/view.ts";
import type { ChirpStore } from "./store.ts";

export function chirpAvatar(
  store: ChirpStore,
  pk: string,
  size: number,
  onClick?: () => void,
): Image {
  const srcSig = signal<string | null>(null);
  const img = new Image()
    .lazy()
    .fill()
    .pixelated()
    .w(size)
    .h(size)
    .flexNone()
    .border(fg(0.25))
    .background(fg(0.08))
    .bindFit(computed((): "cover" => "cover"))
    .bindSource(srcSig);
  let custom = false;
  store
    .identiconDataUri(pk, size)
    .then((uri) => {
      if (!custom) srcSig.set(uri);
    })
    .catch((error: unknown) => {
      console.warn("[chirp] identicon failed:", error);
    });
  const stopAvatar = effect(() => {
    store.profilesVersion.get();
    store
      .customAvatarUrl(pk)
      .then((url) => {
        if (url) {
          custom = true;
          srcSig.set(url);
        }
      })
      .catch((error: unknown) => {
        console.warn("[chirp] avatar failed:", error);
      });
  });
  onCleanup(stopAvatar);
  if (onClick)
    img.cursor("pointer").onClick(() => {
      onClick();
    });
  return img;
}
