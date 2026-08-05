// chirp-window.ts — the small DOM driver for Chirp's two irreducibly-imperative
// composer needs, handed the raw <textarea> element via the toolkit's
// `.hostEl()` escape hatch. Everything else in Chirp (feeds, cards, profile,
// threads, lists, search, relay, notifications) is toolkit widgets on signals;
// only these two genuinely need the DOM:
//   1. a hidden <input type=file> for media attachment (no file-input widget), and
//   2. the @mention autocomplete popover, which needs the textarea's caret
//      (selectionStart / setSelectionRange) and is a body-mounted floater.
// Same seam as cam/machines. DOM-typed driver: checked with the real `dom` lib
// by tsconfig.drivers.json (whose `files` list also exempts it from the no-DOM
// gate), zero `any` — the `.hostEl()` textarea arrives as `unknown` and is
// cast once at entry.

import { alertDialog, confirmDialog, customDialog } from "../../dialog.ts";
import { current, setScreenName } from "../../identity.ts";
import { identiconSvg } from "../../identicon.ts";
import {
  Box,
  Input,
  TextArea,
  Button,
  FieldLabel,
  Widget,
  Span,
  Bold,
  Badge,
  Dot,
  Panel,
  IconButton,
  fg,
  accent,
  monoFont,
} from "../../../sdk/gui/toolkit.ts";
import { listUploads, type UploadAuditRow } from "../../nostr/audit.ts";
import { blossomDelete, blossomServers } from "../../nostr/blossom.ts";
import {
  userRelays,
  setUserRelays,
  normalizeRelayUrl,
  DEFAULT_RELAYS,
} from "../../nostr/relays.ts";
import { ensureNostr } from "../../nostr/ensure.ts";
import { buildRelayList } from "../../chirp/nip.ts";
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

// The popover is a document.body floater, so its CSS is adopted globally once
// (the documented floater exception — same as the classic Chirp popover). Not
// app-body CSS: it styles an element that lives outside every shadow root.
const POPOVER_CSS = `
.chirp-mention-pop {
  position: absolute;
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-fg) / 0.25);
  z-index: 10001;
  min-width: 160px;
  max-width: 260px;
  box-shadow: 2px 2px 6px rgb(0 0 0 / 0.3);
  font-family: 'VT323', monospace;
  font-size: 14px;
}
.chirp-mention-pop-item {
  padding: 4px 8px;
  cursor: var(--cursor-pointer);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: rgb(var(--c-fg) / 1);
}
.chirp-mention-pop-item:hover,
.chirp-mention-pop-item.is-selected {
  background: rgb(var(--c-accent) / 0.18);
  color: rgb(var(--c-accent) / 1);
}
`;
let popoverSheetInstalled = false;
function ensurePopoverCss(): void {
  if (popoverSheetInstalled) return;
  popoverSheetInstalled = true;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(POPOVER_CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

/** Pick a single file via a transient hidden <input type=file>. */
export function openFilePicker(accept: string, onFile: (file: unknown) => void): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = accept;
  input.style.display = "none";
  document.body.appendChild(input);
  input.addEventListener("change", () => {
    const file = input.files && input.files[0];
    input.remove();
    if (file) onFile(file);
  });
  input.click();
}

export interface AutocompleteHost {
  /** Candidate screen-names for the current `@fragment` (already filtered). */
  getCandidates(fragment: string): string[];
}

/** Attach @mention autocomplete to a raw <textarea> element. Returns a
 *  disposer that removes the listeners and the shared popover. */
export function attachAutocomplete(hostEl: unknown, host: AutocompleteHost): () => void {
  const el = hostEl as HTMLTextAreaElement;
  ensurePopoverCss();
  let popoverEl: HTMLElement | null = null;
  let items: string[] = [];
  let index = -1;

  function destroy(): void {
    if (popoverEl) {
      popoverEl.remove();
      popoverEl = null;
    }
    items = [];
    index = -1;
  }

  function highlight(i: number): void {
    if (!popoverEl) return;
    const rows = popoverEl.querySelectorAll(".chirp-mention-pop-item");
    for (let k = 0; k < rows.length; k++) rows[k].classList.toggle("is-selected", k === i);
  }

  function accept(name: string): void {
    const before = el.value.slice(0, el.selectionStart);
    const after = el.value.slice(el.selectionStart);
    const replaced = before.replace(/@([A-Za-z0-9_]*)$/, "@" + name + " ");
    el.value = replaced + after;
    const pos = replaced.length;
    el.setSelectionRange(pos, pos);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    destroy();
    el.focus();
  }

  function render(candidates: string[]): void {
    if (!candidates.length) {
      destroy();
      return;
    }
    if (!popoverEl) {
      popoverEl = document.createElement("div");
      popoverEl.className = "chirp-mention-pop";
      document.body.appendChild(popoverEl);
    }
    popoverEl.textContent = "";
    items = candidates;
    index = -1;
    for (const name of candidates) {
      const row = document.createElement("div");
      row.className = "chirp-mention-pop-item";
      row.textContent = "@" + name;
      row.addEventListener("mousedown", (e: MouseEvent) => {
        e.preventDefault(); // keep the textarea focused
        accept(name);
      });
      popoverEl.appendChild(row);
    }
    const rect = el.getBoundingClientRect();
    popoverEl.style.left = rect.left + "px";
    popoverEl.style.top = rect.bottom + 4 + "px";
  }

  function onInput(): void {
    const before = el.value.slice(0, el.selectionStart);
    const m = /@([A-Za-z0-9_]*)$/.exec(before);
    if (m) render(host.getCandidates(m[1]));
    else destroy();
  }

  function onKeydown(e: KeyboardEvent): void {
    if (!popoverEl) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      index = Math.min(index + 1, items.length - 1);
      highlight(index);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      index = Math.max(index - 1, 0);
      highlight(index);
    } else if (e.key === "Enter" && index >= 0) {
      e.preventDefault();
      accept(items[index]);
    } else if (e.key === "Escape") {
      destroy();
    }
  }

  function onBlur(): void {
    // Delay so a mousedown on a popover row lands first.
    setTimeout(() => destroy(), 150);
  }

  el.addEventListener("input", onInput);
  el.addEventListener("keydown", onKeydown);
  el.addEventListener("blur", onBlur);

  return () => {
    el.removeEventListener("input", onInput);
    el.removeEventListener("keydown", onKeydown);
    el.removeEventListener("blur", onBlur);
    destroy();
  };
}

// ---------------------------------------------------------------------------
// Edit Profile — a DOM form in a customDialog (name / bio / links / avatar
// upload). Kept in the driver because customDialog takes an HTMLElement body
// and the avatar row needs a live <img> preview + file input. Given the current
// user's cached profile, it publishes the edited profile event and updates the
// cross-app screen name; `onSaved` lets the view re-skin already-rendered feeds.
// ---------------------------------------------------------------------------
export interface EditProfileDeps {
  profile: unknown; // the user's latest ProfileEvent, or undefined
  parentWin: unknown;
  onSaved: () => void;
}

export async function openEditProfile(deps: EditProfileDeps): Promise<void> {
  const doc = document;
  const me = current();
  if (!me) return;
  const myPk = me.signingPubkey;
  const prof = deps.profile as ProfileSlice | undefined;

  // Toolkit widgets throughout — the classic form was hand-rolled DOM with
  // inline cssText (never a stylesheet, so no yore-dialog.css dependency), now
  // reproduced as fluent widget calls. The avatar preview/file-input stays a
  // native <img>/<input type=file> (a live blob-URL preview + the file picker
  // affordance are inherently imperative — CLAUDE.md's documented "known
  // gaps" territory), pulled out via `.el` and wired exactly as before.
  const form = new Box().flexCol().gap(10).minW(280);

  const preview = doc.createElement("img");
  preview.width = 64;
  preview.height = 64;
  preview.alt = "";
  preview.style.cssText =
    "width:64px;height:64px;border-radius:50%;object-fit:cover;background:rgb(var(--c-fg) / 0.08);flex:0 0 auto;";
  identiconSvg(myPk, 64).then((svg: string) => {
    if (!preview.dataset.custom) preview.src = "data:image/svg+xml;utf8," + encodeURIComponent(svg);
  });
  if (prof && prof.avatar && prof.avatar.hash) {
    const avatarHash = prof.avatar.hash;
    (async () => {
      let rec: MediaRec | null = (await hasMedia(avatarHash)) ? await getMedia(avatarHash) : null;
      if (!rec) rec = (await netRequestMedia(myPk, avatarHash)) as MediaRec | null;
      if (rec && rec.blob) {
        preview.dataset.custom = "1";
        preview.src = URL.createObjectURL(rec.blob);
      }
    })();
  }

  const fileInput = doc.createElement("input");
  fileInput.type = "file";
  fileInput.accept = "image/*";
  fileInput.hidden = true;
  const changeBtn = new Button("Change…").minW(0);
  const clearBtn = new Button("Use identicon").minW(0);
  const avControls = new Box().flexCol().gap(6).items("start");
  avControls.child(changeBtn).child(clearBtn);
  avControls.el.appendChild(fileInput);
  const avatarRow = new Box().flexRow().items("center").gap(12);
  avatarRow.el.appendChild(preview);
  avatarRow.child(avControls);

  let stagedAvatar: AvatarRef | null | undefined; // undefined = unchanged, null = reset, object = new ref
  let stagedUrl: string | null = null;
  const showIdenticon = () => {
    delete preview.dataset.custom;
    identiconSvg(myPk, 64).then((svg: string) => {
      if (!preview.dataset.custom)
        preview.src = "data:image/svg+xml;utf8," + encodeURIComponent(svg);
    });
  };
  changeBtn.onClick(() => fileInput.click());
  clearBtn.onClick(() => {
    stagedAvatar = null;
    if (stagedUrl) {
      URL.revokeObjectURL(stagedUrl);
      stagedUrl = null;
    }
    showIdenticon();
  });
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = "";
    if (!file) return;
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
      preview.dataset.custom = "1";
      preview.src = stagedUrl;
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

  const nameInputWidget = styleField(new Input({ bare: true }));
  (nameInputWidget.el as HTMLInputElement).maxLength = 40;
  nameInputWidget.value(me.screenName || "");
  nameInputWidget.placeholder("Display name");
  const nameInput = nameInputWidget.el as HTMLInputElement;

  const bioInputWidget = styleField(new TextArea());
  (bioInputWidget.el as HTMLTextAreaElement).maxLength = 200;
  bioInputWidget.rows(3);
  bioInputWidget.value((prof && prof.bio) || "");
  bioInputWidget.placeholder("A short bio");
  bioInputWidget.el.style.resize = "vertical";
  const bioInput = bioInputWidget.el as HTMLTextAreaElement;

  const linksInputWidget = styleField(new TextArea());
  linksInputWidget.rows(3);
  linksInputWidget.value((prof && prof.links ? prof.links : []).join("\n"));
  linksInputWidget.placeholder("https://example.com\n(one link per line)");
  linksInputWidget.el.style.resize = "vertical";
  const linksInput = linksInputWidget.el as HTMLTextAreaElement;

  const nip05InputWidget = styleField(new Input({ bare: true }));
  nip05InputWidget.value((prof && prof.nip05) || "");
  nip05InputWidget.placeholder("name@example.com");
  const nip05Input = nip05InputWidget.el as HTMLInputElement;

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

  const newName = nameInput.value.trim();
  if (newName && newName !== (me.screenName || "")) await setScreenName(newName);
  const links = linksInput.value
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
    bio: bioInput.value,
    links,
    nip05: nip05Input.value.trim() || undefined,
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
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n;
  let i = -1;
  do {
    v /= 1024;
    i++;
  } while (v >= 1024 && i < units.length - 1);
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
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
export async function openChirpSettings(deps: { parentWin?: unknown } = {}): Promise<void> {
  const hint = (text: string) => new Span().size(14).color(fg(0.55)).lineHeight(1.35).text(text);

  // ── relays panel ──
  let relays = userRelays();
  let savedRelays = [...relays];
  const relayStatus = new Span().size(13).color(accent(0.9));
  const relayListBox = new Box().flexCol();
  const saveBtn = new Button("Save & Publish").nowrap().disabled(true);

  const relaysDirty = () =>
    relays.length !== savedRelays.length || relays.some((u, i) => u !== savedRelays[i]);
  const syncSave = () => saveBtn.disabled(!relaysDirty());

  function relayRow(url: string): Widget {
    return new Box()
      .flexRow()
      .gap(8)
      .items("center")
      .padY(4)
      .padX(2)
      .borderBottom(fg(0.08))
      .child(new Dot(6).bg(accent(0.6)))
      .child(new Span().grow().minW(0).font(monoFont()).size(14).color(fg(0.9)).text(url))
      .child(
        new IconButton("close", "Remove relay").iconSize(12).onClick(() => {
          relays = relays.filter((u) => u !== url);
          relayStatus.text("");
          renderRelays();
        }),
      );
  }

  function renderRelays(): void {
    relayListBox.el.textContent = "";
    for (const url of relays) relayListBox.child(relayRow(url));
    syncSave();
  }

  const relayInput = new Input().placeholder("wss://relay.example.com").font(monoFont()).size(14);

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
  relayInput.onEnter(() => addRelay());

  async function onPublishRelays(): Promise<void> {
    relayStatus.text("");
    if (!relays.length) {
      relayStatus.text("Keep at least one relay.");
      return;
    }
    try {
      setUserRelays(relays);
      const h = await ensureNostr();
      await h.publish(buildRelayList(relays));
      savedRelays = [...relays];
      syncSave();
      relayStatus.text("Saved & published to the network (NIP-65).");
    } catch (e) {
      relayStatus.text("Publish failed: " + (e instanceof Error ? e.message : String(e)));
    }
  }
  saveBtn.onClick(() => void onPublishRelays());

  renderRelays();

  const relaysPanel = new Panel("Nostr relays")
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
            .onClick(() => addRelay()),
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
              relays = [...DEFAULT_RELAYS];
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
  const serversPanel = new Panel("Blossom media servers").gap(6);
  for (const url of blossomServers()) {
    serversPanel.child(
      new Box()
        .flexRow()
        .gap(8)
        .items("center")
        .padY(2)
        .child(new Dot(6).bg(accent(0.7)))
        .child(new Span().font(monoFont()).size(14).color(fg(0.85)).text(url)),
    );
  }
  serversPanel.child(
    hint(
      "Media you attach to a post is uploaded to these servers (BUD-02), addressed by its content hash.",
    ),
  );

  const statusLine = new Span().size(13).color(accent(0.9));
  const listBox = new Box().flexCol().scrollY().maxH(260).minH(60);

  function uploadRow(row: UploadAuditRow): Widget {
    const deleted = !!row.deletedAt;
    const head = new Box()
      .flexRow()
      .gap(6)
      .items("center")
      .child(new Bold().font(monoFont()).size(14).text(shortHash(row.sha256)));
    if (deleted) head.child(new Badge().text("deleted").bg(fg(0.15)));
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
            new Span()
              .size(13)
              .color(fg(0.6))
              .text(
                `${row.mime} · ${formatBytes(row.size)} · ${row.sourceApp} · ${formatWhen(row.uploadedAt)}`,
              ),
          )
          .child(new Span().size(12).color(fg(0.45)).font(monoFont()).text(row.server)),
      )
      .child(
        new Button(deleted ? "Deleted" : "Delete")
          .tint()
          .nowrap()
          .disabled(deleted)
          .onClick(() => void onDelete(row)),
      );
  }

  async function renderList(): Promise<void> {
    const rows = await listUploads({ includeDeleted: true });
    listBox.el.textContent = "";
    if (!rows.length) {
      listBox.child(new Span().size(14).color(fg(0.5)).italic().padY(10).text("No uploads yet."));
      return;
    }
    for (const row of rows) listBox.child(uploadRow(row));
  }

  async function onDelete(row: UploadAuditRow): Promise<void> {
    if (row.deletedAt) return;
    const ok = await confirmDialog(
      "Ask the Blossom server to delete this blob?\n\n" +
        "This only removes the copy on that server. Other servers and notes " +
        "that link the hash may keep it alive.",
      { title: "Delete upload", okLabel: "Delete" },
    );
    if (!ok) return;
    try {
      await blossomDelete(row.id);
      statusLine.text("Deleted on server (best-effort).");
    } catch (e) {
      statusLine.text("Delete failed: " + (e instanceof Error ? e.message : String(e)));
    }
    await renderList();
  }

  await renderList();

  const uploadsPanel = new Panel("Uploads from this desktop")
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
    body: body.el,
    okLabel: "Close",
    cancel: false,
    parent: deps.parentWin ?? null,
  });
}
