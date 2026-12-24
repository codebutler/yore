// chirp-window.ts — Chirp's two irreducibly-imperative composer needs, now
// DOM-free per #627/#807: local file picking moved into sdk/platform
// (`pickLocalFile` in sdk/system/files/local-picker.ts — the capability-host pattern
// PR #806 landed), and the `@mention` autocomplete popover rides
// `sdk/gui/inline-completion.ts` — an app-neutral widget (trigger character +
// candidate source are opts, no Chirp-specific naming baked in), NOT the
// platform layer: a shared/generic layer must never know about a specific
// app. So this file only ever calls typed, DOM-free platform seams and
// toolkit/gui widgets. Checked with the no-DOM lib by tsconfig.nodom.json.

import { createReadUrl } from "../../sdk/system/files/read-url.ts";
import { alertDialog, confirmDialog } from "../../sdk/system/dialog.ts";
import { customDialog } from "../../sdk/system/dialog.ts";
import { currentIdentity as current, setScreenName } from "../../sdk/system/identity.ts";
import { identiconSvg } from "../../sdk/std/identicon.ts";
import { pickLocalFile } from "../../sdk/system/files/local-picker.ts";
import { attachInlineCompletion } from "../../sdk/gui/inline-completion.ts";
import {
  Box,
  Input,
  TextArea,
  Button,
  Widget,
  Badge,
  accentColor as accent,
  foregroundColor as fg,
  inputColor as input,
  type Window,
  Text,
  Image,
  Frame,
} from "../../sdk/gui/toolkit.ts";
import {
  blossomServers,
  defaultRelays,
  deleteUpload,
  normalizeRelayUrl,
  publish,
  setUserRelays,
  uploads,
  userRelays,
  type NostrUpload,
} from "../../sdk/system/nostr.ts";
import { buildRelayList } from "./service/nip.ts";
import { MAX_MEDIA_BYTES, MediaTooLargeError, prepareMedia } from "./service/media.ts";
import { getMedia, hasMedia, putMedia } from "./service/store.ts";
import {
  publishProfile as netPublishProfile,
  requestMedia as netRequestMedia,
} from "./service/net.ts";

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
export function attachAutocomplete(field: TextArea, host: AutocompleteHost): () => void {
  return attachInlineCompletion<string>(field, {
    trigger: "@",
    getCandidates: (fragment) => host.getCandidates(fragment),
  });
}

// ---------------------------------------------------------------------------
// Edit Profile — a customDialog form (name / bio / links / avatar upload).
// Given the current user's cached profile, it publishes the edited profile
// event and updates the cross-app screen name; `onSaved` lets the view
// re-skin already-rendered feeds. Toolkit widgets own the form and live
// avatar preview; the upload button drives the platform file picker instead
// of a hidden file input.
// ---------------------------------------------------------------------------
export interface EditProfileDeps {
  profile: unknown; // the user's latest ProfileEvent, or undefined
  parentWin: Window;
  onSaved: () => void;
}

export async function openEditProfile(deps: EditProfileDeps): Promise<void> {
  const me = current();
  if (!me) return;
  const myPk = me.pubkey;
  const prof = deps.profile as ProfileSlice | undefined;

  const form = new Box().flexCol().gap(10).minW(280);

  // Avatar preview — a toolkit Image widget. An identicon by default, replaced
  // by the profile's real avatar (once fetched) or a freshly staged upload.
  // `hasCustomAvatar` is a plain race guard: the identicon fetch and the
  // avatar-hash fetch can both be in flight, and a late-resolving identicon
  // must not clobber a real avatar that already landed (or a user's in-dialog
  // upload).
  const preview = new Image()
    .lazy()
    .fill()
    .pixelated()
    .w(64)
    .h(64)
    .rounded(999)
    .objectFit("cover")
    .background(fg(0.08))
    .flexNone();
  let hasCustomAvatar = false;
  const showIdenticon = () => {
    identiconSvg(myPk, 64)
      .then((svg: string) => {
        if (!hasCustomAvatar) preview.source("data:image/svg+xml;utf8," + encodeURIComponent(svg));
      })
      .catch((error: unknown) => {
        console.warn("[chirp] profile identicon failed:", error);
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
        preview.source((await createReadUrl(rec.blob)).url);
      }
    })().catch((error: unknown) => {
      console.warn("[chirp] profile avatar failed:", error);
    });
  }

  let stagedAvatar: AvatarRef | null | undefined; // undefined = unchanged, null = reset, object = new ref
  let stagedUrl: string | null = null;
  const readStagedUrl = () => stagedUrl;
  const changeBtn = new Button("Change…").minW(0);
  const clearBtn = new Button("Use identicon").minW(0);
  changeBtn.onClick(() => {
    pickLocalFile("image/*", (file) => {
      (async () => {
        try {
          const media = (await prepareMedia(file)) as {
            blob: Blob;
            mime: string;
            w?: number;
            h?: number;
            hash: string;
          };
          await putMedia(media.hash, {
            blob: media.blob,
            mime: media.mime,
            w: media.w,
            h: media.h,
          });
          stagedAvatar = { hash: media.hash, mime: media.mime, w: media.w, h: media.h };
          const { url } = await createReadUrl(media.blob);
          if (stagedUrl) URL.revokeObjectURL(stagedUrl);
          stagedUrl = url;
          hasCustomAvatar = true;
          preview.source(stagedUrl);
        } catch (err) {
          // Deliberately a screen modal, NOT a sheet on the Chirp window: this
          // fires from inside the Edit Profile SHEET, and openDialog cancels the
          // existing sheet when a second one opens on the same parent — which
          // would destroy the half-filled profile form to show an error about it.
          if (err instanceof MediaTooLargeError) {
            await alertDialog(
              `That image is too large. The limit is ${String(Math.round(MAX_MEDIA_BYTES / (1024 * 1024)))} MB.`,
            );
          } else {
            await alertDialog("That file isn't a supported image.");
          }
        }
      })().catch((error: unknown) => {
        console.warn("[chirp] avatar selection failed:", error);
      });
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
  avatarRow.child(preview);
  avatarRow.child(avControls);

  // Reproduces the classic `fieldStyle` recipe exactly (full width,
  // border-box, 4/6 padding, bg-input, fg(1) text, fg(.25) border).
  function styleField(w: Input): Input;
  function styleField(w: TextArea): TextArea;
  function styleField(w: Input | TextArea): Input | TextArea {
    if (w instanceof Input) {
      return w
        .wFull()
        .boxBorder()
        .padX(6)
        .padY(4)
        .background(input())
        .foreground(fg())
        .border(fg(0.25));
    }
    return w
      .wFull()
      .boxBorder()
      .padX(6)
      .padY(4)
      .background(input())
      .foreground(fg())
      .border(fg(0.25));
  }

  const nameInputWidget = styleField(new Input({ bare: true }))
    .maxLen(40)
    .value(me.screenName || "")
    .placeholder("Display name");

  const bioInputWidget = styleField(new TextArea())
    .maxLen(200)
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
    const wrap = new Box().flexCol().gap(4);
    control.ariaLabel(labelText);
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
  }).result();
  const lastStagedUrl = readStagedUrl();
  if (lastStagedUrl) URL.revokeObjectURL(lastStagedUrl);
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

// ── Chirp Settings (relays + Blossom media) ─────────────────────────────────
// The NIP-65 relay list and Blossom settings live with Chirp — today's sole
// consumer of public Nostr relays and Blossom (Settings → YoreNet keeps only
// the fabric status + system identity). If another app grows a Nostr/Blossom
// dependency, promote this into a shared settings surface. Imperative
// (rebuild-on-change) rather than reactive: the dialog is transient and built
// outside any view ownership root, so signals/effects would leak.

function shortHash(sha: string): string {
  if (sha.length <= 14) return sha;
  return sha.slice(0, 10) + "…" + sha.slice(-4);
}

function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 1024) return `${String(n)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n;
  let i = -1;
  do {
    v /= 1024;
    i++;
  } while (v >= 1024 && i < units.length - 1);
  return `${String(v < 10 ? v.toFixed(1) : Math.round(v))} ${String(units[i])}`;
}

function formatWhen(ts: number): string {
  try {
    const d = new Date(ts);
    return (
      d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) +
      " " +
      d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    );
  } catch {
    return String(ts);
  }
}

/** Chirp's Settings dialog: the NIP-65 relay list editor, the Blossom server
 *  list, and the audit log of media uploaded from this desktop with
 *  best-effort per-server delete. */
export async function openChirpSettings(deps: { parentWin?: Window } = {}): Promise<void> {
  const hint = (text: string) =>
    new Text().style("inline").size(14).foreground(fg(0.55)).lineHeight(1.35).text(text);

  // ── relays panel ──
  let relays = userRelays();
  let savedRelays = [...relays];
  const relayStatus = new Text().style("inline").size(13).foreground(accent(0.9));
  const relayListBox = new Box().flexCol();
  const saveBtn = new Button("Save & Publish").nowrap().enabled(false);

  const relaysDirty = () =>
    relays.length !== savedRelays.length || relays.some((u, i) => u !== savedRelays[i]);
  const syncSave = () => saveBtn.enabled(relaysDirty());

  function relayRow(url: string): Widget {
    const row = new Box().flexRow().gap(8).items("center").padY(4).padX(2).borderBottom(fg(0.08));
    row.child(new Badge().dot(6).background(accent(0.6)));
    return row
      .child(
        new Text().style("inline").grow().minW(0).codeFont().size(14).foreground(fg(0.9)).text(url),
      )
      .child(
        new Button("Remove relay")
          .look("icon")
          .iconName("close")
          .iconSize(12)
          .onClick(() => {
            relays = relays.filter((u) => u !== url);
            relayStatus.text("");
            renderRelays();
          }),
      );
  }

  function renderRelays(): void {
    relayListBox.clearChildren();
    for (const url of relays) relayListBox.child(relayRow(url));
    syncSave();
  }

  const relayInput = new Input().placeholder("wss://relay.example.com").codeFont().size(14);

  function addRelay(): void {
    relayStatus.text("");
    const url = normalizeRelayUrl(relayInput.getValue());
    if (!url) {
      relayStatus.text("Enter a wss:// relay URL.");
      return;
    }
    if (relays.includes(url)) {
      relayStatus.text("That relay is already listed.");
      return;
    }
    relays = [...relays, url];
    relayInput.clear();
    renderRelays();
  }
  relayInput.onEnter(() => {
    addRelay();
  });

  async function onPublishRelays(): Promise<void> {
    relayStatus.text("");
    if (!relays.length) {
      relayStatus.text("Keep at least one relay.");
      return;
    }
    try {
      await setUserRelays(relays);
      await publish(buildRelayList(relays));
      savedRelays = [...relays];
      syncSave();
      relayStatus.text("Saved & published to the network (NIP-65).");
    } catch (e) {
      relayStatus.text("Publish failed: " + (e instanceof Error ? e.message : String(e)));
    }
  }
  saveBtn.onClick(() => void onPublishRelays());

  renderRelays();

  const relaysPanel = new Frame("Nostr relays")
    .look("panel")
    .gap(6)
    .child(relayListBox)
    .child(
      new Box()
        .flexRow()
        .gap(8)
        .mT(4)
        .child(relayInput)
        .child(
          new Button("Add")
            .tint()
            .nowrap()
            .onClick(() => {
              addRelay();
            }),
        ),
    )
    .child(
      new Box()
        .flexRow()
        .gap(8)
        .items("center")
        .mT(2)
        .child(saveBtn)
        .child(
          new Button("Reset to Defaults")
            .tint()
            .nowrap()
            .onClick(() => {
              relays = defaultRelays();
              relayStatus.text("");
              renderRelays();
            }),
        ),
    )
    .child(relayStatus)
    .child(
      hint(
        "Relays carry your posts and messages. The list is published as NIP-65 (kind 10002) so peers know where to reach you.",
      ),
    );

  // ── blossom servers panel ──
  const serversPanel = new Frame("Blossom media servers").look("panel").gap(6);
  for (const url of blossomServers()) {
    const row = new Box().flexRow().gap(8).items("center").padY(2);
    row.child(new Badge().dot(6).background(accent(0.7)));
    row.child(new Text().style("inline").codeFont().size(14).foreground(fg(0.85)).text(url));
    serversPanel.child(row);
  }
  serversPanel.child(
    hint(
      "Media you attach to a post is uploaded to these servers (BUD-02), addressed by its content hash.",
    ),
  );

  const statusLine = new Text().style("inline").size(13).foreground(accent(0.9));
  const listBox = new Box().flexCol().scrollY().maxH(260).minH(60);

  function uploadRow(row: NostrUpload): Widget {
    const deleted = !!row.deletedAt;
    const head = new Box()
      .flexRow()
      .gap(6)
      .items("center")
      .child(new Text(shortHash(row.sha256)).style("bold").codeFont().size(14));
    if (deleted) head.child(new Badge("deleted").background(fg(0.15)));
    return new Box()
      .flexRow()
      .gap(10)
      .items("center")
      .padY(7)
      .padX(2)
      .borderBottom(fg(0.08))
      .opacity(deleted ? 0.55 : 1)
      .child(
        new Box()
          .flexCol()
          .gap(2)
          .grow()
          .minW(0)
          .child(head)
          .child(
            new Text()
              .style("inline")
              .size(13)
              .foreground(fg(0.6))
              .text(
                `${row.mime} · ${formatBytes(row.size)} · ${row.sourceApp} · ${formatWhen(row.uploadedAt)}`,
              ),
          )
          .child(
            new Text().style("inline").size(12).foreground(fg(0.45)).codeFont().text(row.server),
          ),
      )
      .child(
        new Button(deleted ? "Deleted" : "Delete")
          .tint()
          .nowrap()
          .enabled(!deleted)
          .onClick(() => void onDelete(row)),
      );
  }

  async function renderList(): Promise<void> {
    const rows = await uploads(true);
    listBox.clearChildren();
    if (!rows.length) {
      listBox.child(
        new Text()
          .style("inline")
          .size(14)
          .foreground(fg(0.5))
          .italic()
          .padY(10)
          .text("No uploads yet."),
      );
      return;
    }
    for (const row of rows) listBox.child(uploadRow(row));
  }

  async function onDelete(row: NostrUpload): Promise<void> {
    if (row.deletedAt) return;
    // Screen modal on purpose — raised from inside the Chirp Settings sheet;
    // a second sheet on the same parent would tear that settings window down.
    const ok = await confirmDialog(
      "Ask the Blossom server to delete this blob?\n\n" +
        "This only removes the copy on that server. Other servers and notes " +
        "that link the hash may keep it alive.",
      { title: "Delete upload", okLabel: "Delete" },
    );
    if (!ok) return;
    try {
      await deleteUpload(row.id);
      statusLine.text("Deleted on server (best-effort).");
    } catch (e) {
      statusLine.text("Delete failed: " + (e instanceof Error ? e.message : String(e)));
    }
    await renderList();
  }

  await renderList();

  const uploadsPanel = new Frame("Uploads from this desktop")
    .look("panel")
    .gap(6)
    .child(listBox)
    .child(statusLine)
    .child(
      hint(
        "Every media upload from this desktop is logged here. Delete asks the hosting server to drop its copy — best-effort; other servers may keep theirs.",
      ),
    );

  const body = new Box()
    .flexCol()
    .gap(10)
    .w(420)
    .maxW("100%")
    .child(relaysPanel)
    .child(serversPanel)
    .child(uploadsPanel);

  await customDialog({
    title: "Chirp Settings",
    body,
    okLabel: "Close",
    cancel: false,
    parent: deps.parentWin ?? null,
  }).result();
}
