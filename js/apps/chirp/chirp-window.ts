// chirp-window.ts — Chirp's two irreducibly-imperative composer needs, now
// DOM-free per #627/#807: local file picking moved into sdk/platform
// (`pickLocalFile` in sdk/platform/dom.ts — the capability-host pattern
// PR #806 landed), and the `@mention` autocomplete popover rides
// `sdk/gui/inline-completion.ts` — an app-neutral widget (trigger character +
// candidate source are opts, no Chirp-specific naming baked in), NOT the
// platform layer: a shared/generic layer must never know about a specific
// app. So this file only ever calls typed, DOM-free platform seams and
// toolkit/gui widgets. Checked with the no-DOM lib by tsconfig.nodom.json.

import { alertDialog, customDialog } from "../../dialog.ts";
import { current, setScreenName } from "../../identity.ts";
import { identiconSvg } from "../../identicon.ts";
import { createEl, mountHostChild, pickLocalFile } from "../../../sdk/platform/dom.ts";
import { attachInlineCompletion } from "../../../sdk/gui/inline-completion.ts";
import { Box, Input, TextArea, Button, FieldLabel, Widget, fg } from "../../../sdk/gui/toolkit.ts";
import { MAX_MEDIA_BYTES, MediaTooLargeError, prepareMedia } from "../../chirp/media.ts";
import { getMedia, hasMedia, putMedia } from "../../chirp/store.ts";
import {
  publishProfile as netPublishProfile,
  requestMedia as netRequestMedia,
} from "../../chirp/net.ts";

// Structural slices of the chirp protocol payloads this driver reads
// (payload typing across chirp is a separate burn-down).
interface AvatarRef {
  hash: string;
  mime?: string;
  w?: number;
  h?: number;
}
interface ProfileSlice {
  bio?: string;
  links?: string[];
  avatar?: AvatarRef;
  nip05?: string;
}
interface MediaRec {
  blob?: Blob;
  mime?: string;
  w?: number;
  h?: number;
}

/** Pick a single local file via the OS file picker. */
export function openFilePicker(accept: string, onFile: (file: File) => void): void {
  pickLocalFile(accept, onFile);
}

export interface AutocompleteHost {
  /** Candidate screen-names for the current `@fragment` (already filtered). */
  getCandidates(fragment: string): string[];
}

/** Attach @mention autocomplete to a `.hostEl()` textarea handout — Chirp's
 *  own `@`-trigger + screen-name-list instantiation of the app-neutral
 *  `sdk/gui/inline-completion.ts` widget. Returns a disposer that removes
 *  the listeners and the shared popover. */
export function attachAutocomplete(hostEl: unknown, host: AutocompleteHost): () => void {
  return attachInlineCompletion<string>(hostEl, {
    trigger: "@",
    getCandidates: (fragment) => host.getCandidates(fragment),
  });
}

// ---------------------------------------------------------------------------
// Edit Profile — a customDialog form (name / bio / links / avatar upload).
// Given the current user's cached profile, it publishes the edited profile
// event and updates the cross-app screen name; `onSaved` lets the view
// re-skin already-rendered feeds. Toolkit widgets throughout except the
// avatar preview (a raw `<img>` via `createEl`, for the live blob-URL
// preview); the upload button drives the platform file picker instead of a
// hidden `<input type=file>`.
// ---------------------------------------------------------------------------
export interface EditProfileDeps {
  profile: unknown; // the user's latest ProfileEvent, or undefined
  parentWin: unknown;
  onSaved: () => void;
}

export async function openEditProfile(deps: EditProfileDeps): Promise<void> {
  const me = current();
  if (!me) return;
  const myPk = me.signingPubkey;
  const prof = deps.profile as ProfileSlice | undefined;

  const form = new Box().flexCol().gap(10).minW(280);

  // Avatar preview — a raw `<img>` (a live blob-URL preview is inherently
  // imperative, CLAUDE.md's documented "known gaps" territory; built via
  // sdk/platform's `createEl` rather than a toolkit widget, and mounted into
  // its row through `mountHostChild` so this file never reads `.el`/`.raw`).
  // Reproduces the classic inline-style recipe exactly. An identicon by
  // default, replaced by the profile's real avatar (once fetched) or a
  // freshly staged upload. `hasCustomAvatar` is a plain race guard: the
  // identicon fetch and the avatar-hash fetch can both be in flight, and a
  // late-resolving identicon must not clobber a real avatar that already
  // landed (or a user's in-dialog upload).
  const preview = createEl("img");
  preview.attr("width", "64");
  preview.attr("height", "64");
  preview.attr("alt", "");
  preview.style("width", "64px");
  preview.style("height", "64px");
  preview.style("border-radius", "50%");
  preview.style("object-fit", "cover");
  preview.style("background", fg(0.08));
  preview.style("flex", "0 0 auto");
  let hasCustomAvatar = false;
  const showIdenticon = () => {
    identiconSvg(myPk, 64).then((svg: string) => {
      if (!hasCustomAvatar)
        preview.attr("src", "data:image/svg+xml;utf8," + encodeURIComponent(svg));
    });
  };
  showIdenticon();
  if (prof && prof.avatar && prof.avatar.hash) {
    const avatarHash = prof.avatar.hash;
    (async () => {
      let rec: MediaRec | null = (await hasMedia(avatarHash)) ? await getMedia(avatarHash) : null;
      if (!rec) rec = (await netRequestMedia(myPk, avatarHash)) as MediaRec | null;
      if (rec && rec.blob) {
        hasCustomAvatar = true;
        preview.attr("src", URL.createObjectURL(rec.blob));
      }
    })();
  }

  let stagedAvatar: AvatarRef | null | undefined; // undefined = unchanged, null = reset, object = new ref
  let stagedUrl: string | null = null;
  const changeBtn = new Button("Change…").minW(0);
  const clearBtn = new Button("Use identicon").minW(0);
  changeBtn.onClick(() => {
    pickLocalFile("image/*", async (file) => {
      try {
        const media = (await prepareMedia(file)) as {
          blob: Blob;
          mime: string;
          w?: number;
          h?: number;
          hash: string;
        };
        await putMedia(media.hash, { blob: media.blob, mime: media.mime, w: media.w, h: media.h });
        stagedAvatar = { hash: media.hash, mime: media.mime, w: media.w, h: media.h };
        if (stagedUrl) URL.revokeObjectURL(stagedUrl);
        stagedUrl = URL.createObjectURL(media.blob);
        hasCustomAvatar = true;
        preview.attr("src", stagedUrl);
      } catch (err) {
        if (err instanceof MediaTooLargeError) {
          await alertDialog(
            `That image is too large. The limit is ${Math.round(MAX_MEDIA_BYTES / (1024 * 1024))} MB.`,
          );
        } else {
          await alertDialog("That file isn't a supported image.");
        }
      }
    });
  });
  clearBtn.onClick(() => {
    stagedAvatar = null;
    if (stagedUrl) {
      URL.revokeObjectURL(stagedUrl);
      stagedUrl = null;
    }
    hasCustomAvatar = false;
    showIdenticon();
  });
  const avControls = new Box().flexCol().gap(6).items("start").child(changeBtn).child(clearBtn);
  const avatarRow = new Box().flexRow().items("center").gap(12);
  avatarRow.hostEl((rowEl) => mountHostChild(rowEl, preview));
  avatarRow.child(avControls);

  // Reproduces the classic `fieldStyle` recipe exactly (full width,
  // border-box, 4/6 padding, bg-input, fg(1) text, fg(.25) border).
  function styleField<T extends Widget>(w: T): T {
    return w
      .w("100%")
      .boxBorder()
      .padX(6)
      .padY(4)
      .bg("var(--bg-input)")
      .color(fg(1))
      .border(fg(0.25));
  }

  const nameInputWidget = styleField(new Input({ bare: true }))
    .maxLen(40)
    .value(me.screenName || "")
    .placeholder("Display name");

  const bioInputWidget = styleField(new TextArea())
    .attr("maxlength", "200")
    .rows(3)
    .value((prof && prof.bio) || "")
    .placeholder("A short bio")
    .resizable("vertical");

  const linksInputWidget = styleField(new TextArea())
    .rows(3)
    .value((prof && prof.links ? prof.links : []).join("\n"))
    .placeholder("https://example.com\n(one link per line)")
    .resizable("vertical");

  const nip05InputWidget = styleField(new Input({ bare: true }))
    .value((prof && prof.nip05) || "")
    .placeholder("name@example.com");

  const field = (labelText: string, control: Widget) => {
    const wrap = new FieldLabel().flexCol().gap(4);
    wrap.child(new Box().opacity(0.7).text(labelText));
    wrap.child(control);
    return wrap;
  };
  form
    .child(field("Avatar", avatarRow))
    .child(field("Name", nameInputWidget))
    .child(field("Bio", bioInputWidget))
    .child(field("NIP-05", nip05InputWidget))
    .child(field("Links", linksInputWidget));

  const ok = await customDialog({
    title: "Edit Profile",
    body: form,
    okLabel: "Save",
    cancelLabel: "Cancel",
    parent: deps.parentWin,
  });
  if (stagedUrl) URL.revokeObjectURL(stagedUrl);
  if (!ok) return;

  const newName = nameInputWidget.getValue().trim();
  if (newName && newName !== (me.screenName || "")) await setScreenName(newName);
  const links = linksInputWidget
    .getValue()
    .split("\n")
    .map((s: string) => s.trim())
    .filter(Boolean);
  const fields: {
    name: string;
    bio: string;
    links: string[];
    nip05?: string;
    avatar?: AvatarRef;
  } = {
    name: newName || me.screenName || "",
    bio: bioInputWidget.getValue(),
    links,
    nip05: nip05InputWidget.getValue().trim() || undefined,
  };
  if (stagedAvatar === undefined) {
    if (prof && prof.avatar) fields.avatar = prof.avatar;
  } else if (stagedAvatar) {
    fields.avatar = stagedAvatar;
  }
  await netPublishProfile(fields);
  deps.onSaved();
}
