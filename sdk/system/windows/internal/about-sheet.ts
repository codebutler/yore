// about-sheet.ts — the per-app About dialog opened by `app.about` in any app
// window's Command Palette (`WindowHost.showAbout`). Shows the app's icon,
// name, description and copyright, and — when the app declares open-source
// credits on its manifest — lists each credited component with its license,
// copyright notice, upstream/source links and an on-demand verbatim license
// viewer read from the repository's vendored license assets.

import {
  Box,
  Button,
  Icon,
  Link,
  Text,
  accentColor,
  computed,
  foregroundColor,
  signal,
  type Window,
} from "../../../gui/toolkit.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { root, type Dispose } from "../../../std/signal.ts";
import { APPS, getProc, type AppCredit } from "../../apps.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";

/** Resolved metadata shown in an app's About dialog. */
export interface AboutInfo {
  readonly appId: string | null;
  readonly label: string;
  readonly icon: string;
  readonly description: string | null;
  readonly subtitle: string;
  readonly credits: readonly AppCredit[];
}

/** An open About dialog. */
export interface AboutDialogHandle {
  /** Resolved info displayed by the dialog. */
  readonly info: AboutInfo;
  /** Settles when the dialog closes. */
  readonly closed: Promise<void>;
}

/** Resolves an app's About metadata from `APPS` with safe fallbacks. */
export function aboutInfoFor(owner: Window): AboutInfo {
  const appId = owner.app();
  const manifest = appId ? APPS[appId] : undefined;
  const label = manifest?.label || owner.getTitle() || "Application";
  const icon = manifest?.icon || "px-window";
  const description = manifest?.description?.trim() || null;
  const subtitle = manifest?.installedPath ? "Wrench App · Yore" : "Yore · © 2026 Eric Butler";
  const credits = manifest?.credits ?? [];
  return { appId, label, icon, description, subtitle, credits };
}

/** Reads and joins a credit's verbatim license files and/or inline text. */
export async function loadCreditLicenseText(
  credit: AppCredit,
  readAsset: ((path: string) => Promise<Uint8Array>) | null,
): Promise<string> {
  const sections: string[] = [];
  const files = credit.licenseFiles ?? [];
  const decoder = new TextDecoder("utf-8");

  if (files.length > 0 && readAsset) {
    const loaded = await Promise.all(
      files.map(async (path) => {
        try {
          const bytes = await readAsset(path);
          return { path, text: decoder.decode(bytes).trim() };
        } catch {
          return { path, text: null };
        }
      }),
    );
    const multi = files.length > 1 || Boolean(credit.licenseText);
    for (const item of loaded) {
      if (item.text) {
        const name = item.path.slice(item.path.lastIndexOf("/") + 1);
        sections.push(multi ? `── ${name} (${item.path}) ──\n\n${item.text}` : item.text);
      } else {
        sections.push(`License file unavailable: ${item.path}`);
      }
    }
  } else if (files.length > 0 && !readAsset) {
    sections.push(`License file(s): ${files.join(", ")}`);
  }

  if (credit.licenseText) {
    const trimmed = credit.licenseText.trim();
    if (trimmed) sections.push(trimmed);
  }

  return sections.join("\n\n") || `Licensed under ${credit.license}.`;
}

/** Short display label for an upstream URL. */
function linkHostLabel(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, "");
    const path = parsed.pathname.replace(/\/+$/, "");
    if (host === "github.com" && path.length > 1) return `github.com${path}`;
    return host;
  } catch {
    return url;
  }
}

/** Reads the app's process AbortSignal when the app runtime is bound. */
function processSignalFor(appId: string | null): AbortSignal | null {
  if (!appId) return null;
  try {
    return getProc(appId).signal;
  } catch {
    return null;
  }
}

/** Builds one credit card inside the About dialog's Open-Source Software list. */
function buildCreditCard(
  credit: AppCredit,
  readAsset: ((path: string) => Promise<Uint8Array>) | null,
): Box {
  const card = new Box()
    .flexCol()
    .gap(5)
    .padding(10)
    .rounded(6)
    .border(foregroundColor(0.15), 1)
    .background(foregroundColor(0.03));

  // Title + version + license pill.
  const header = new Box().flexRow().items("center").justify("between").gap(8).wrap();
  const titleGroup = new Box().flexRow().items("baseline").gap(6).wrap();
  titleGroup.child(new Text(credit.name).style("bold").size(12));
  if (credit.version) {
    titleGroup.child(new Text(`v${credit.version}`).size(11).foreground(foregroundColor(0.55)));
  }
  const badge = new Box()
    .padX(6)
    .padY(1)
    .rounded(4)
    .background(accentColor(0.14))
    .child(new Text(credit.license).size(10).weight("medium").foreground(accentColor()));
  header.children([titleGroup, badge]);
  card.child(header);

  if (credit.description) {
    card.child(new Text(credit.description).size(11).foreground(foregroundColor(0.8)));
  }
  if (credit.copyright) {
    card.child(new Text(credit.copyright).size(11).foreground(foregroundColor(0.65)));
  }
  if (credit.note) {
    card.child(new Text(credit.note).size(11).foreground(foregroundColor(0.7)));
  }

  const hasLicenseBody = Boolean(credit.licenseFiles?.length || credit.licenseText);
  const actions = new Box().flexRow().items("center").gap(12).wrap();

  if (credit.url) {
    actions.child(new Link(credit.url, linkHostLabel(credit.url), { accented: true }).size(11));
  }
  if (credit.sourceUrl && credit.sourceUrl !== credit.url) {
    actions.child(new Link(credit.sourceUrl, "Source Code", { accented: true }).size(11));
  }

  if (hasLicenseBody) {
    const expanded = signal(false);
    const licenseContent = signal<string | null>(null);
    let loading = false;

    const toggle = new Button("View License")
      .look("ghost")
      .size(11)
      .padX(6)
      .padY(2)
      .bindText(computed(() => (expanded.get() ? "Hide License" : "View License")))
      .onClick(() => {
        const next = !expanded.get();
        expanded.set(next);
        if (next && licenseContent.get() === null && !loading) {
          loading = true;
          void loadCreditLicenseText(credit, readAsset).then((text) => {
            licenseContent.set(text);
          });
        }
      });
    actions.child(toggle);
    card.child(actions);

    const licensePane = new Box()
      .maxH(180)
      .overflowY("auto")
      .padding(8)
      .rounded(4)
      .border(foregroundColor(0.12), 1)
      .background(foregroundColor(0.05))
      .bindHidden(computed(() => !expanded.get()))
      .child(
        new Text()
          .style("codeBlock")
          .size(10)
          .preWrap()
          .foreground(foregroundColor(0.85))
          .bindText(computed(() => licenseContent.get() ?? "Loading license…")),
      );
    card.child(licensePane);
  } else if (credit.url || credit.sourceUrl) {
    card.child(actions);
  }

  return card;
}

/** Builds the toolkit body for an app's About dialog. */
export function buildAboutBody(
  info: AboutInfo,
  environment: UiEnvironment | null,
): { readonly body: Box; readonly dispose: Dispose } {
  let dispose: Dispose = () => {};
  const body = root((stop) => {
    dispose = stop;
    const readAsset = environment ? (path: string) => environment.services.assets.read(path) : null;

    if (info.credits.length === 0) {
      // Compact, centered classic About layout for apps without OSS credits.
      const box = new Box().flexCol().items("center").gap(8).w(300).padY(6);
      box.child(new Icon(info.icon, { box: 48, icon: 40 }));
      box.child(new Text(info.label).style("heading3").align("center"));
      if (info.description) {
        box.child(
          new Text(info.description).size(12).align("center").foreground(foregroundColor(0.75)),
        );
      }
      box.child(new Text(info.subtitle).size(11).align("center").foreground(foregroundColor(0.55)));
      return box;
    }

    // Full layout with header + scrollable Open-Source Software credits.
    const box = new Box().flexCol().gap(10).grow().minH(0);

    const header = new Box().flexRow().items("center").gap(12);
    header.child(new Icon(info.icon, { box: 48, icon: 40 }));
    const meta = new Box().flexCol().gap(3).grow().minW(0);
    meta.child(new Text(info.label).style("heading3"));
    if (info.description) {
      meta.child(new Text(info.description).size(12).foreground(foregroundColor(0.78)));
    }
    meta.child(new Text(info.subtitle).size(11).foreground(foregroundColor(0.55)));
    header.child(meta);
    box.child(header);

    box.child(new Box().h(1).background(foregroundColor(0.15)));

    const sectionRow = new Box().flexRow().items("center").justify("between").gap(8);
    sectionRow.child(new Text("Open-Source Software").style("section"));
    const countText =
      info.credits.length === 1 ? "1 component" : `${String(info.credits.length)} components`;
    sectionRow.child(new Text(countText).size(11).foreground(foregroundColor(0.55)));
    box.child(sectionRow);

    const list = new Box().flexCol().gap(8).overflowY("auto").grow().minH(0).padR(4);
    for (const credit of info.credits) {
      list.child(buildCreditCard(credit, readAsset));
    }
    box.child(list);

    return box;
  });

  return { body, dispose };
}

/** Open About dialogs, deduplicated by app id (or window identity if unregistered). */
const openDialogs = new Map<string | Window, Promise<AboutDialogHandle | null>>();

/**
 * Opens the About dialog for `owner`'s app. Returns the active handle when
 * already open, or null if `owner` is no longer mounted.
 */
export function openAboutDialog(owner: Window): Promise<AboutDialogHandle | null> {
  const key: string | Window = owner.app() ?? owner;
  const existing = openDialogs.get(key);
  if (existing) return existing;

  const opening = (async (): Promise<AboutDialogHandle | null> => {
    const { customDialog } = await import("../../dialog.ts");
    if (owner.lifecycle !== "mounted") return null;

    const info = aboutInfoFor(owner);
    const environment = widgetKernel(owner).environment;
    const { body, dispose } = buildAboutBody(info, environment);
    const hasCredits = info.credits.length > 0;

    const dialog = customDialog({
      title: `About ${info.label}`,
      body,
      okLabel: "OK",
      cancel: false,
      parent: null,
      signal: processSignalFor(info.appId),
      ...(hasCredits
        ? {
            growBody: true,
            resize: { width: 500, height: 460, minWidth: 380, minHeight: 320 },
          }
        : {}),
    });

    const closed = dialog.result().then(
      () => void 0,
      () => void 0,
    );
    void closed.finally(() => {
      dispose();
      openDialogs.delete(key);
    });
    return { info, closed };
  })();

  openDialogs.set(key, opening);
  void opening.then(
    (handle) => {
      if (!handle) openDialogs.delete(key);
    },
    () => openDialogs.delete(key),
  );
  return opening;
}

/** Opens the About dialog for `owner`'s app and settles when it closes. */
export async function showAbout(owner: Window): Promise<void> {
  await (
    await openAboutDialog(owner)
  )?.closed;
}
