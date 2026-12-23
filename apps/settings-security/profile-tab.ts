// Profile Transfer tab for Settings ▸ Security (#2706).
// Browser hosts render the unified atomic single-file profile exporter;
// native desktop hosts render imported browser folder-grant reauthorization;
// Yore on Linux renders what brings an exported profile to the computer.

import { computed, signal } from "../../sdk/std/signal.ts";
import {
  Badge,
  Box,
  Button,
  EmptyState,
  Frame,
  Icon,
  Input,
  Progress,
  Style,
  Text,
  accentColor as accent,
  autoLength,
  dangerColor as danger,
  each,
  foregroundColor as fg,
  successColor as success,
  warningColor as warn,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import {
  dismissImportedHostMount,
  exportBrowserProfileArchive,
  inspectProfileMigrationStatus,
  reauthorizeImportedHostMount,
  type AuthorizedHostMountInfo,
  type PendingHostMountGrant,
  type ProfileExportReceipt,
  type ProfileMigrationStatus,
} from "../../sdk/system/profile-migration.ts";

import { formatBytes, hostProfileImport } from "./profile-import.ts";
import { buildProfileImportPanel } from "./profile-import-panel.ts";

export interface ProfileTransferTab {
  readonly widget: Box;
  refresh(): Promise<void>;
  readonly pendingCount: ReturnType<typeof computed<number>>;
}

function backendLabel(backend: ProfileMigrationStatus["homeBackend"]): string {
  if (backend === "opfs") return "OPFS (yorefs)";
  if (backend === "indexeddb") return "IndexedDB (yore-vfs fallback)";
  return "Native SQLite";
}

function flushPanel(title: string): Frame {
  const panel = new Frame(title).look("panel").padX(0).padB(8).gap(6);
  panel.titleWidget?.padX(10);
  return panel;
}

function hint(text: string): Text {
  return new Text().size(13).lineHeight(1.4).foreground(fg(0.55)).text(text);
}

/** The tab where profiles are brought to the computer. */
function buildImportTab(
  profile: NonNullable<ReturnType<typeof hostProfileImport>>,
  window: Window,
): ProfileTransferTab {
  return {
    widget: new Box()
      .flexCol()
      .p(8)
      .grow()
      .minH(0)
      .scrollY()
      .child(buildProfileImportPanel(profile, window)),
    refresh: () => profile.refresh(),
    pendingCount: computed(() => 0),
  };
}

export function buildProfileTransferTab(window: Window): ProfileTransferTab {
  const profile = hostProfileImport();
  if (profile) return buildImportTab(profile, window);

  const status = signal<ProfileMigrationStatus | null>(null);
  const loadError = signal<string | null>(null);
  const loading = signal(false);

  const passphrase = signal("");
  const confirmPassphrase = signal("");
  const exporting = signal(false);
  const progressStep = signal("");
  const progressFraction = signal(0);
  const exportError = signal<string | null>(null);
  const receipt = signal<ProfileExportReceipt | null>(null);

  const mountBusyKey = signal<string | null>(null);
  const mountNotice = signal<string | null>(null);
  const mountError = signal<string | null>(null);

  const pendingCount = computed(() => status.get()?.pendingHostMounts.length ?? 0);

  async function refresh(): Promise<void> {
    loading.set(true);
    loadError.set(null);
    try {
      status.set(await inspectProfileMigrationStatus());
    } catch (error) {
      loadError.set(error instanceof Error ? error.message : String(error));
    } finally {
      loading.set(false);
    }
  }

  const passphraseValidation = computed(() => {
    const pass = passphrase.get();
    const confirm = confirmPassphrase.get();
    if (!pass && !confirm) return { ok: false, note: "Enter a 16–1024 character passphrase." };
    if (pass.length < 16)
      return {
        ok: false,
        note: `Passphrase needs at least 16 characters (${String(pass.length)}/16).`,
      };
    if (pass.length > 1024)
      return { ok: false, note: "Passphrase must be at most 1024 characters." };
    if (pass !== confirm) return { ok: false, note: "Passphrases do not match." };
    return {
      ok: true,
      note: "Passphrase confirmed — identity keys will be encrypted with AES-256-GCM.",
    };
  });

  const canStartExport = computed(() => {
    const s = status.get();
    if (!s?.canExport || exporting.get() || loading.get()) return false;
    if (s.unknownOwners.length > 0) return false;
    return passphraseValidation.get().ok;
  });

  const passInput = new Input()
    .password()
    .size(14)
    .h(autoLength())
    .padY(4)
    .padX(6)
    .placeholder("Transfer passphrase (16–1024 chars)")
    .spellcheck(false)
    .onInput((value) => {
      passphrase.set(value);
      exportError.set(null);
    });

  const confirmInput = new Input()
    .password()
    .size(14)
    .h(autoLength())
    .padY(4)
    .padX(6)
    .placeholder("Confirm transfer passphrase")
    .spellcheck(false)
    .onInput((value) => {
      confirmPassphrase.set(value);
      exportError.set(null);
    });

  async function startExport(): Promise<void> {
    if (!canStartExport.get()) return;
    exporting.set(true);
    exportError.set(null);
    receipt.set(null);
    progressStep.set("Preparing profile export…");
    progressFraction.set(0.02);
    try {
      const result = await exportBrowserProfileArchive(passphrase.get(), {
        onProgress(update) {
          progressStep.set(update.step);
          progressFraction.set(update.fraction);
        },
      });
      if (!result) {
        progressStep.set("Export cancelled.");
        progressFraction.set(0);
        return;
      }
      receipt.set(result);
      passphrase.set("");
      confirmPassphrase.set("");
      passInput.value("");
      confirmInput.value("");
      await refresh();
    } catch (error) {
      exportError.set(error instanceof Error ? error.message : String(error));
    } finally {
      exporting.set(false);
    }
  }

  async function onReauthorize(key: string): Promise<void> {
    if (mountBusyKey.get()) return;
    mountBusyKey.set(key);
    mountError.set(null);
    mountNotice.set(null);
    try {
      const result = await reauthorizeImportedHostMount(key);
      if (!result) {
        mountNotice.set("Folder selection cancelled.");
        return;
      }
      mountNotice.set(
        result.mountedPath
          ? `Mounted host folder at ${result.mountedPath}.`
          : "Folder reauthorized.",
      );
      await refresh();
    } catch (error) {
      mountError.set(error instanceof Error ? error.message : String(error));
    } finally {
      mountBusyKey.set(null);
    }
  }

  async function onDismiss(key: string): Promise<void> {
    if (mountBusyKey.get()) return;
    mountBusyKey.set(key);
    mountError.set(null);
    mountNotice.set(null);
    try {
      await dismissImportedHostMount(key);
      mountNotice.set("Imported folder grant dismissed.");
      await refresh();
    } catch (error) {
      mountError.set(error instanceof Error ? error.message : String(error));
    } finally {
      mountBusyKey.set(null);
    }
  }

  // ── Profile Storage Summary Panel ──
  const summaryMeta = computed(() => {
    const s = status.get();
    if (!s) return loading.get() ? "Inspecting profile storage…" : "Profile status unavailable.";
    if (!s.canExport) {
      const auth = s.authorizedHostMounts.length;
      const pend = s.pendingHostMounts.length;
      return `Home: ${backendLabel(s.homeBackend)} · ${String(auth)} mounted · ${String(pend)} awaiting reauthorization`;
    }
    const ownerWord = s.owners.length === 1 ? "owner" : "owners";
    const settingWord = s.localSettingCount === 1 ? "setting" : "settings";
    return `Home: ${backendLabel(s.homeBackend)} · ${String(s.owners.length)} storage ${ownerWord} · ${String(s.localSettingCount)} ${settingWord}`;
  });

  const hostMountWarning = computed(() => {
    const grants = status.get()?.browserHostMounts ?? [];
    if (!grants.length) return "";
    const labels = grants.map((grant) => grant.name ?? grant.key).join(", ");
    return `Browser folder grants (${labels}) cannot be copied directly. Their labels are included in the archive so you can reauthorize them on the native desktop.`;
  });

  const unknownOwnerWarning = computed(() => {
    const unknown = status.get()?.unknownOwners ?? [];
    if (!unknown.length) return "";
    return `Unrecognized storage owner(s) block export so no data is silently dropped: ${unknown.map((o) => o.name).join(", ")}.`;
  });

  const redownloadableNote = computed(() => {
    const caches = status.get()?.redownloadableCaches ?? [];
    if (!caches.length) return "";
    return `Re-downloadable caches (${caches.map((c) => c.name).join(", ")}) are recorded in the manifest and skipped automatically on import.`;
  });

  const summaryPanel = flushPanel("Profile Storage")
    .child(
      new Box()
        .flexRow()
        .gap(8)
        .padX(10)
        .align("center")
        .child(
          new Box()
            .flexCol()
            .grow()
            .minW(0)
            .child(new Text().size(13).lineHeight(1.35).foreground(fg(0.9)).bindText(summaryMeta)),
        )
        .child(
          new Button()
            .text("Refresh")
            .flexNone()
            .bindEnabled(computed(() => !loading.get()))
            .onClick(() => void refresh()),
        ),
    )
    .child(
      new Text()
        .size(13)
        .lineHeight(1.35)
        .padX(10)
        .foreground(danger(0.95))
        .bindText(computed(() => loadError.get() ?? ""))
        .bindVisible(computed(() => Boolean(loadError.get()))),
    )
    .child(
      new Text()
        .size(13)
        .lineHeight(1.35)
        .padX(10)
        .foreground(danger(0.95))
        .bindText(unknownOwnerWarning)
        .bindVisible(computed(() => Boolean(unknownOwnerWarning.get()))),
    )
    .child(
      new Text()
        .size(13)
        .lineHeight(1.35)
        .padX(10)
        .foreground(warn(0.95))
        .bindText(hostMountWarning)
        .bindVisible(computed(() => Boolean(hostMountWarning.get()))),
    )
    .child(
      new Text()
        .size(13)
        .lineHeight(1.35)
        .padX(10)
        .foreground(fg(0.55))
        .bindText(redownloadableNote)
        .bindVisible(computed(() => Boolean(redownloadableNote.get()))),
    );

  // ── Browser Unified Atomic Export Panel ──
  const receiptHeadline = computed(() => {
    const r = receipt.get();
    if (!r) return "";
    return `Saved ${r.filename} (${formatBytes(r.totalBytes)}) · ${backendLabel(r.homeBackend)}`;
  });

  const receiptDetail = computed(() => {
    const r = receipt.get();
    if (!r) return "";
    const deferFlag = r.hostMountGrants.length > 0 ? " --defer-host-mounts" : "";
    return `SHA-256: ${r.sha256.slice(0, 16)}… · On Linux, open it in Settings ▸ Security ▸ Profile Transfer. On macOS: bun scripts/native/compose-profile-transfer.ts${deferFlag} ${r.filename} <new-profile-dir>`;
  });

  const exportPanel = flushPanel("Export Profile Archive")
    .bindVisible(computed(() => status.get()?.canExport === true))
    .child(
      hint(
        "Creates one verified .yoreprofile archive containing preferences, service databases, " +
          "Home files and history, encrypted identity keys, Linux disks, local media, and NDK cache. " +
          "Keep other apps idle while exporting.",
      ).padX(10),
    )
    .child(new Box().flexCol().gap(6).padX(10).child(passInput).child(confirmInput))
    .child(
      new Text()
        .size(13)
        .lineHeight(1.35)
        .padX(10)
        .foreground(fg(0.65))
        .bindText(computed(() => passphraseValidation.get().note)),
    )
    .child(
      new Box()
        .flexRow()
        .gap(8)
        .padX(10)
        .align("center")
        .child(
          new Button()
            .tint()
            .text("Export Profile Archive…")
            .bindEnabled(canStartExport)
            .onClick(() => void startExport()),
        ),
    )
    .child(
      new Box()
        .flexCol()
        .gap(4)
        .padX(10)
        .bindVisible(
          computed(() => exporting.get() || (Boolean(progressStep.get()) && !receipt.get())),
        )
        .child(
          new Progress()
            .wFull()
            .bindValue(computed(() => Math.round(progressFraction.get() * 100))),
        )
        .child(new Text().size(13).foreground(fg(0.75)).bindText(progressStep)),
    )
    .child(
      new Text()
        .size(13)
        .lineHeight(1.35)
        .padX(10)
        .foreground(danger(0.95))
        .bindText(computed(() => exportError.get() ?? ""))
        .bindVisible(computed(() => Boolean(exportError.get()))),
    )
    .child(
      new Box()
        .padX(10)
        .bindVisible(computed(() => receipt.get() !== null))
        .child(
          new Box()
            .flexCol()
            .gap(3)
            .padX(10)
            .padY(6)
            .background(success(0.1))
            .border(success(0.35))
            .child(
              new Text().style("bold").size(13).foreground(success(0.95)).bindText(receiptHeadline),
            )
            .child(
              new Text()
                .size(12)
                .lineHeight(1.35)
                .foreground(fg(0.8))
                .selectable()
                .bindText(receiptDetail),
            ),
        ),
    );

  // ── Native Host-Mount Reauthorization Panel ──
  const EMPTY_PENDING: PendingHostMountGrant = { key: " empty", name: "", importedAt: 0 };
  const pendingRows = each(
    computed(() => {
      const list = status.get()?.pendingHostMounts ?? [];
      return list.length ? list : [EMPTY_PENDING];
    }),
    (grant) =>
      grant.key === " empty"
        ? new EmptyState("No imported folder grants need reauthorization.").padY(8)
        : new Box()
            .flexRow()
            .gap(8)
            .padY(4)
            .padX(10)
            .align("center")
            .hover(new Style().background(accent(0.08)))
            .child(new Icon("folder").w(16).h(16).foreground(warn(0.9)).flexNone())
            .child(
              new Box()
                .flexCol()
                .grow()
                .minW(0)
                .child(new Text().style("inline").foreground(fg(0.95)).ellipsis().text(grant.name))
                .child(
                  new Badge()
                    .text("Needs reauthorization")
                    .background(warn(0.2))
                    .foreground(warn(0.95)),
                ),
            )
            .child(
              new Button()
                .tint()
                .text("Choose Folder…")
                .flexNone()
                .bindEnabled(computed(() => mountBusyKey.get() === null))
                .onClick(() => void onReauthorize(grant.key)),
            )
            .child(
              new Button()
                .text("Dismiss")
                .flexNone()
                .bindEnabled(computed(() => mountBusyKey.get() === null))
                .onClick(() => void onDismiss(grant.key)),
            ),
  )
    .flexCol()
    .gap(2)
    .maxH(180)
    .scrollY();

  const EMPTY_AUTHORIZED: AuthorizedHostMountInfo = {
    key: " empty",
    name: "",
    path: "",
    authorizedAt: 0,
  };
  const authorizedRows = each(
    computed(() => {
      const list = status.get()?.authorizedHostMounts ?? [];
      return list.length ? list : [EMPTY_AUTHORIZED];
    }),
    (mount) =>
      mount.key === " empty"
        ? new EmptyState("No native host folders are currently mounted.").padY(6)
        : new Box()
            .flexRow()
            .gap(8)
            .padY(3)
            .padX(10)
            .align("center")
            .child(new Icon("monitor").w(16).h(16).foreground(accent(0.85)).flexNone())
            .child(
              new Box()
                .flexCol()
                .grow()
                .minW(0)
                .child(new Text().style("inline").foreground(fg(0.95)).ellipsis().text(mount.name))
                .child(
                  new Text()
                    .style("inline")
                    .size(12)
                    .foreground(fg(0.55))
                    .ellipsis()
                    .text(mount.path),
                ),
            ),
  )
    .flexCol()
    .gap(2)
    .maxH(140)
    .scrollY();

  const nativeMountsPanel = flushPanel("Imported Folder Grants")
    .bindVisible(computed(() => status.get()?.canReauthorizeHostMounts === true))
    .child(
      hint(
        "Browser directory handles cannot transfer automatically. Choose each local folder on " +
          "this computer to reauthorize and mount it, or dismiss it.",
      ).padX(10),
    )
    .child(pendingRows)
    .child(
      new Text()
        .size(13)
        .padX(10)
        .foreground(success(0.95))
        .bindText(computed(() => mountNotice.get() ?? ""))
        .bindVisible(computed(() => Boolean(mountNotice.get()))),
    )
    .child(
      new Text()
        .size(13)
        .padX(10)
        .foreground(danger(0.95))
        .bindText(computed(() => mountError.get() ?? ""))
        .bindVisible(computed(() => Boolean(mountError.get()))),
    )
    .child(
      new Text().style("bold").size(13).padX(10).foreground(fg(0.7)).text("Authorized Folders"),
    )
    .child(authorizedRows);

  const widget = new Box()
    .flexCol()
    .gap(10)
    .p(8)
    .grow()
    .minH(0)
    .scrollY()
    .child(summaryPanel)
    .child(exportPanel)
    .child(nativeMountsPanel);

  return { widget, refresh, pendingCount };
}
