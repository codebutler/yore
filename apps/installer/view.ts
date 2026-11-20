// Setup wizard view (sdk/gui toolkit, DOM-free) — the NSIS Modern-UI page
// deck: banner pages (Welcome / Finish), interior pages (Choose Components /
// progress), and the footer control strip ([‹ Back] [Next ›] … [Cancel]).
// This is a PASSIVE view: sdk/system/packages.js drives it through the
// installerUI() controller in index.ts; the view renders state and resolves
// footer clicks, nothing more.

import { signal, computed, effect, type Signal } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  Widget,
  Box,
  Button,
  Checkbox,
  Icon,
  Progress,
  accentColor as accent,
  foregroundColor as fg,
  inputColor as bgInput,
  windowColor as bgWindow,
  em,
  Text,
  ListView,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";
import { itemAt } from "../../sdk/std/array.ts";

class InstallerPage extends Widget {
  constructor(kind: "welcome" | "finish" | "progress" | "components") {
    super("box");
    this.ariaLabel(`Installer ${kind}`);
  }
}

/** Format a byte count in human-friendly SI units (matches the decimal MB the
 *  components page shows). e.g. 4_700_000 → "4.7 MB", 512 → "512 B". */
export function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${String(units[i])}`;
}

export interface ComponentSpec {
  pkgId: string;
  title: string;
  optional?: boolean;
  state?: string; // "missing" | "current" | "stale"
  totalBytes?: number;
}

interface FooterBtn {
  label?: string;
  enabled?: boolean;
}
export interface FooterCfg {
  back?: FooterBtn | false;
  next?: FooterBtn | false;
  cancel?: FooterBtn | false;
}

type Page =
  // Welcome and Finish share the banner layout; `role` keeps the classic
  // External drivers target the visible page and accessible action names.
  | { kind: "banner"; role: "welcome" | "finish"; title: string; text: string }
  | { kind: "components"; title: string; text: string; rows: ComponentRow[] }
  | { kind: "progress" };

interface ComponentRow extends ComponentSpec {
  checked: Signal<boolean>;
  locked: boolean;
}

export interface InstallerView {
  retitle(title: string): void;
  /** Banner page — used for both Welcome and Finish (role = the classic
   *  semantic page element external drivers target). */
  showBanner(role: "welcome" | "finish", title: string, text: string): void;
  showComponents(title: string, text: string, components: ComponentSpec[]): void;
  /** pkgIds of the checked component rows (empty when not on that page). */
  checkedComponents(): string[];
  showProgress(heading: string, message: string, isError: boolean): void;
  /** Reset the bar for a new download: indeterminate until the first chunk
   *  (0 when a total is known), stats cleared. */
  beginProgress(totalBytes: number): void;
  /** Advance the bar (block-snapped) + stats for `loaded` of the begin total. */
  progress(loaded: number): void;
  /** Post-download phase: drop the stuck 100% fill for an indeterminate
   *  marching hatch while verify/write/mount run (no byte-level progress). */
  beginInstalling(): void;
  /** Freeze the bar on the error page (indeterminate would keep sweeping). */
  freezeProgress(): void;
  /** Configure the footer buttons; false hides one. */
  setFooter(cfg: FooterCfg): void;
  /** Resolve with the mapped key when one of the mapped buttons is clicked. */
  awaitClick(map: Partial<Record<"back" | "next" | "cancel", string>>): Promise<string>;
  dispose(): void;
}

function installerView(cx: ViewCx): { root: Window } & Omit<InstallerView, "dispose"> {
  const mobile = isMobile();
  const page = signal<Page>({ kind: "banner", role: "welcome", title: "Setup", text: "" });
  const footer = signal<FooterCfg>({});
  // Progress-page content — separate signals so ticks don't rebuild the page.
  const heading = signal("Installing");
  const message = signal("Preparing…");
  const isError = signal(false);
  let progressTotal = 0;
  const statsBytes = signal("");
  const statsPct = signal("0%");

  // Rebuilt with each progress page (bindWidget disposes page children); the
  // imperative progress methods always address the current instance.
  let bar = new Progress();

  // Footer clicks resolve the controller's pending awaitClick.
  let pending: { map: Partial<Record<string, string>>; resolve: (k: string) => void } | null = null;
  function clicked(btn: "back" | "next" | "cancel"): void {
    const key = pending?.map[btn];
    if (key == null || !pending) return;
    const { resolve } = pending;
    pending = null;
    resolve(key);
  }
  cx.action("back", () => {
    clicked("back");
  });
  cx.action("next", () => {
    clicked("next");
  });
  cx.action("cancel", () => {
    clicked("cancel");
  });

  // ── Pages ─────────────────────────────────────────────────────────────

  const headerIcon = () => new Icon("cd").w(36).h(36).flexNone();

  // Banner page (Welcome / Finish): accent vertical strip with a large glyph,
  // then a big title + intro copy.
  function bannerPage(role: "welcome" | "finish", title: string, text: string): Widget {
    return new InstallerPage(role)
      .flexRow()
      .items("stretch")
      .grow()
      .minH(0)
      .child(
        new Box()
          .flexNone()
          .w(120)
          .flexRow()
          .items("center")
          .justify("center")
          .linearGradient(160, [{ color: accent(0.85) }, { color: accent(0.45) }])
          // The glyph uses the window background colour so it reads light on
          // the accent band in light mode (and flips with the theme).
          // (Was `rgb(var(--c-bg))` — a nonexistent token, and --bg-* tokens
          // are full colors so wrapping in rgb() is malformed anyway.)
          .child(new Icon("cd").w(56).h(56).foreground(bgWindow())),
      )
      .child(
        new Box()
          .grow()
          .flexCol()
          .justify("center")
          .gap(12)
          .p(22)
          .child(new Text(title).size(em(1.4)).weight("bold"))
          .child(new Text().foreground(fg(0.75)).preLine().text(text)),
      );
  }

  // Interior-page header band: bold heading + subtitle, installer glyph at
  // right, divider underneath.
  function headerBand(head: Box | Text, sub: Box | Text): Box {
    return new Box()
      .flexRow()
      .items("center")
      .justify("between")
      .gap(12)
      .padY(12)
      .padX(14)
      .background(bgInput())
      .borderBottom(fg(0.25))
      .child(new Box().flexCol().gap(2).minW(0).child(head).child(sub))
      .child(headerIcon());
  }

  function progressPage(): InstallerPage {
    const stats = new Box()
      .flexRow()
      .justify("between")
      .gap(8)
      .tabularNums()
      .foreground(fg(0.7))
      .child(new Text().bindText(statsBytes))
      .child(new Text().bindText(statsPct));
    bar = new Progress().chunky().wFull();
    // Error state paints the message in full accent (.setup.is-error).
    const msg = new Text().bindText(message);
    msg.own(effect(() => void msg.foreground(isError.get() ? accent(1) : fg(0.7))));
    return new InstallerPage("progress")
      .flexCol()
      .grow()
      .minH(0)
      .child(headerBand(new Text().size(18).weight("bold").bindText(heading), msg))
      .child(
        new Box()
          .grow()
          .flexCol()
          .justify("center")
          .padY(18)
          .padX(16)
          .child(new Box().flexCol().gap(8).child(bar).child(stats)),
      );
  }

  function componentsPage(title: string, text: string, rows: ComponentRow[]): InstallerPage {
    const list = new Box()
      .flexCol()
      .gap(2)
      .wFull()
      // The ListView inside is `.grow()`: it only gets height if this box grows
      // to fill the page, otherwise it collapses to the box's 6px padding.
      .grow()
      .minH(0)
      .border(fg(0.3))
      .background(bgInput())
      .p(6);
    const components = new ListView<number>()
      .noBorder()
      .grow()
      .minH(0)
      .picking(false)
      .onRowNeeded(({ index, row }) => {
        const c = itemAt(rows, index);
        if (!c) return;
        const note =
          c.state === "current"
            ? "Installed"
            : c.state === "stale"
              ? "Update available"
              : c.totalBytes
                ? fmtBytes(c.totalBytes)
                : "";
        const check = new Checkbox().enabled(!c.locked);
        check.checked(c.checked.get());
        check.onChange((on) => {
          c.checked.set(on);
        });
        // The native <label>-wraps-<input> click-to-toggle the classic row got
        // for free is replicated explicitly here since ListRow is a plain div;
        // the checkbox's own click is stopped from also bubbling into the
        // row's onClick (which would otherwise double-toggle it back off).
        check.onClick(() => ({ type: "consume" }));
        row
          .cursor(c.locked ? "default" : "pointer")
          .child(check)
          .child(new Text().grow().minW(0).text(c.title))
          .child(new Text().flexNone().foreground(fg(0.6)).tabularNums().text(note));
        if (!c.locked)
          row.onClick(() => {
            c.checked.set(!c.checked.get());
          });
      })
      .rows(rows.map((c, index) => ({ id: index, label: c.title })));
    list.child(components);
    return new InstallerPage("components")
      .flexCol()
      .grow()
      .minH(0)
      .child(
        // Unlike the progress page's .setup-heading/.setup-message, the classic
        // .nsis-components-title/-text carried NO rules — both paint PLAIN
        // (inherited size/weight/color). Port what painted, not the analogy.
        headerBand(new Text().text(title), new Text().text(text)),
      )
      .child(new Box().grow().minH(0).flexCol().justify("start").padY(12).padX(16).child(list));
  }

  const pages = bindWidget(() => {
    const p = page.get();
    switch (p.kind) {
      case "banner":
        return bannerPage(p.role, p.title, p.text);
      case "components":
        return componentsPage(p.title, p.text, p.rows);
      case "progress":
        return progressPage();
    }
  });

  // ── Footer ────────────────────────────────────────────────────────────
  const btnCfg = (key: "back" | "next" | "cancel") => computed(() => footer.get()[key]);
  function footerBtn(key: "back" | "next" | "cancel", defLabel: string): Button {
    const cfg = btnCfg(key);
    return (
      new Button()
        .text(defLabel)
        .ariaLabel(`Installer ${key}`)
        // Absent AND false both hide (classic setFooter semantics).
        .bindHidden(computed(() => !cfg.get()))
        .bindEnabled(computed(() => (cfg.get() || {}).enabled !== false))
        .bindText(computed(() => (cfg.get() || {}).label ?? defLabel))
        .onClick(() => {
          cx.dispatch(key);
        })
    );
  }
  const footerBar = new Box()
    .flexRow()
    .items("center")
    .gap(6)
    .padY(8)
    .padX(12)
    .borderTop(fg(0.25))
    .background(bgInput())
    .child(new Box().grow())
    .child(footerBtn("back", "‹ Back"))
    .child(footerBtn("next", "Next ›"))
    .child(footerBtn("cancel", "Cancel"));

  // ── Assembly ──────────────────────────────────────────────────────────
  // pages fills, footer pinned at the bottom (classic .setup column).
  const root = cx.window;
  root.fill().background(bgWindow());
  if (!mobile) root.minW(400);
  pages.flexCol().grow().minH(0);
  root.child(pages).child(footerBar);

  return {
    retitle: (t) => cx.window.title(t),
    showBanner: (role, title, text) => {
      page.set({ kind: "banner", role, title, text });
    },
    showComponents: (title, text, components) => {
      page.set({
        kind: "components",
        title,
        text,
        rows: components.map((c) => ({
          ...c,
          // current/optional installs are locked-on (uninstall lives in the
          // control panel); required are always locked-on; the rest toggle.
          locked: !c.optional || c.state === "current",
          checked: signal(!c.optional || c.state !== "missing"),
        })),
      });
    },
    checkedComponents: () => {
      const p = page.get();
      return p.kind === "components"
        ? p.rows.filter((r) => r.checked.get()).map((r) => r.pkgId)
        : [];
    },
    showProgress: (h, m, err) => {
      heading.set(h);
      message.set(m);
      isError.set(err);
      if (page.get().kind !== "progress") page.set({ kind: "progress" });
    },
    beginProgress: (totalBytes) => {
      progressTotal = totalBytes || 0;
      bar.value(null); // indeterminate until the first chunk
      if (totalBytes) bar.value(0);
      statsPct.set(totalBytes ? "0%" : "");
      statsBytes.set(totalBytes ? `0 B / ${fmtBytes(totalBytes)}` : "");
    },
    progress: (loaded) => {
      if (!progressTotal) return;
      const frac = Math.min(1, loaded / progressTotal);
      bar.fraction(frac);
      statsPct.set(`${String(Math.round(frac * 100))}%`);
      statsBytes.set(`${fmtBytes(loaded)} / ${fmtBytes(progressTotal)}`);
    },
    beginInstalling: () => {
      bar.value(null); // indeterminate marching hatch
      statsBytes.set("");
      statsPct.set("");
    },
    freezeProgress: () => {
      // Without a value the bar stays indeterminate (the animation keeps
      // sweeping on the error page) — pin it to whatever was reached.
      if (bar.isIndeterminate()) bar.value(0);
    },
    setFooter: (cfg) => {
      footer.set(cfg);
    },
    awaitClick: (map) =>
      new Promise<string>((resolve) => {
        pending = { map, resolve };
      }),
    root,
  };
}

export function buildInstallerView(window: Window): InstallerView {
  const { dispose, ...handle } = mountView(window, installerView);
  return { ...handle, dispose };
}
