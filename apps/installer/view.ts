// Setup wizard view (sdk/gui toolkit, DOM-free) — the NSIS Modern-UI page
// deck: banner pages (Welcome / Finish), interior pages (Choose Components /
// progress), and the footer control strip ([‹ Back] [Next ›] … [Cancel]).
// This is a PASSIVE view: sdk/system/packages.js drives it through the
// installerUI() controller in index.ts; the view renders state and resolves
// footer clicks, nothing more.

import { signal, computed, effect } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  Widget,
  Box,
  Button,
  Icon,
  Progress,
  accentColor as accent,
  foregroundColor as fg,
  inputColor as bgInput,
  windowColor as bgWindow,
  em,
  Text,
  Tree,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type MountedView, type ViewCx } from "../../sdk/gui/view.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";
import { byteSize } from "../../sdk/std/number-format.ts";
import {
  componentTree,
  describeRow,
  firstRow,
  fmtBytes,
  groupIds,
  initialChecks,
  pickedPackages,
  spaceRequired,
  toggleRow,
  type ComponentsRequest,
} from "./components.ts";

export { fmtBytes, type ComponentSpec, type ComponentsRequest } from "./components.ts";

class InstallerPage extends Widget {
  constructor(kind: "welcome" | "finish" | "progress" | "components") {
    super("box");
    this.ariaLabel(`Installer ${kind}`);
  }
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
  | {
      kind: "components";
      title: string;
      text: string;
      icon: string;
      request: ComponentsRequest;
    }
  | { kind: "progress" };

export type InstallerView = MountedView<InstallerViewControls>;

interface InstallerViewControls {
  retitle(title: string): void;
  /** Banner page — used for both Welcome and Finish (role = the classic
   *  semantic page element external drivers target). */
  showBanner(role: "welcome" | "finish", title: string, text: string): void;
  /** The Choose Components page: the request's packages as a tree of
   *  checkboxes, a description box and the space they need. `icon` is the
   *  header's glyph (a disc by default). */
  showComponents(title: string, text: string, request: ComponentsRequest, icon?: string): void;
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
  /** The window is closing: answer a pending wait as Cancel would, or as
   *  Next when the page has no Cancel (the Finish page). */
  dismiss(): void;
}

function installerView(cx: ViewCx): { root: Window } & InstallerViewControls {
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
  // The Choose Components page's checked packages (components.ts).
  const checks = signal<Set<string>>(new Set());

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

  const headerIcon = (name = "cd") => new Icon(name.replace(/^px-/, "")).w(36).h(36).flexNone();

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
  function headerBand(head: Box | Text, sub: Box | Text, icon?: string): Box {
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
      .child(headerIcon(icon));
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

  // NSIS's Choose Components page: the components as a tree of checkboxes
  // (groups fold; a group's box is partly checked when some of its rows
  // are), the highlighted row's description under it, and the space the
  // checked ones need. The model is components.ts; this only draws it.
  function componentsPage(p: Extract<Page, { kind: "components" }>): InstallerPage {
    const { request } = p;
    const highlight = signal<string | null>(firstRow(request));
    const tree = new Tree()
      .ariaLabel("Components")
      .grow()
      .minH(0)
      .border(fg(0.3))
      .background(bgInput())
      .expanded(groupIds(request))
      .onCheck((id, on) => {
        checks.set(toggleRow(request, checks.get(), id, on));
      })
      // Rows are ticked with Space; Enter is the wizard's, as everywhere else
      // on the page. A tree would take it to choose the row again.
      .onKeys((key) => {
        if (key.key !== "Enter") return;
        key.preventDefault();
        cx.dispatch("next");
      });
    tree.own(effect(() => void tree.nodes(componentTree(request, checks.get()))));
    tree.own(effect(() => void tree.value(highlight.get())));
    const description = computed(() => describeRow(request, checks.get(), highlight.get()));
    const space = computed(() => fmtBytes(spaceRequired(request.components, checks.get())));
    const descBox = new Box()
      .role("group")
      .ariaLabel("Component description")
      .tabIndex(0)
      .scrollY()
      .flexNone()
      .h(70)
      .p(6)
      .border(fg(0.3))
      .flexCol()
      .gap(2)
      .child(new Text().weight("bold").bindText(computed(() => description.get().title)))
      .child(new Text().foreground(fg(0.75)).bindText(computed(() => description.get().text)));
    tree.onSelect((id) => {
      highlight.set(id);
      descBox.scrollTo(0, 0);
    });
    return new InstallerPage("components")
      .flexCol()
      .grow()
      .minH(0)
      .child(
        // Unlike the progress page's .setup-heading/.setup-message, the classic
        // .nsis-components-title/-text carried NO rules — both paint PLAIN
        // (inherited size/weight/color). Port what painted, not the analogy.
        headerBand(new Text().text(p.title), new Text().text(p.text), p.icon),
      )
      .child(
        new Box()
          .grow()
          .minH(0)
          .flexCol()
          .gap(8)
          .padY(10)
          .padX(14)
          .child(
            new Box()
              .grow()
              .minH(0)
              .flexRow()
              .items("stretch")
              .gap(12)
              .child(
                new Box()
                  .flexNone()
                  .w(mobile ? 96 : 130)
                  .flexCol()
                  .justify("between")
                  .child(new Text().text("Components:"))
                  .child(
                    new Box()
                      .flexCol()
                      .child(new Text().text("Space required:"))
                      .child(new Text().tabularNums().bindText(space)),
                  ),
              )
              .child(new Box().grow().minW(0).minH(0).flexCol().gap(6).child(tree).child(descBox)),
          ),
      );
  }

  const pages = bindWidget(() => {
    const p = page.get();
    switch (p.kind) {
      case "banner":
        return bannerPage(p.role, p.title, p.text);
      case "components":
        return componentsPage(p);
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
    // NSIS's branding line, dim at the footer's left.
    .child(new Text().grow().foreground(fg(0.45)).text("Yore Install System"))
    .child(footerBtn("back", "‹ Back"))
    // Enter presses it (Next, Install, Finish) while it is enabled.
    .child(footerBtn("next", "Next ›").defaultButton(true))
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
    showComponents: (title, text, request, icon = "cd") => {
      checks.set(initialChecks(request.components));
      page.set({
        kind: "components",
        title,
        text,
        icon,
        request,
      });
    },
    checkedComponents: () => {
      const p = page.get();
      return p.kind === "components" ? pickedPackages(p.request.components, checks.get()) : [];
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
      statsBytes.set(totalBytes ? `0 B / ${byteSize(totalBytes)}` : "");
    },
    progress: (loaded) => {
      if (!progressTotal) return;
      const frac = Math.min(1, loaded / progressTotal);
      bar.fraction(frac);
      statsPct.set(`${String(Math.round(frac * 100))}%`);
      statsBytes.set(`${byteSize(loaded)} / ${byteSize(progressTotal)}`);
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
    dismiss: () => {
      clicked(pending?.map.cancel != null ? "cancel" : "next");
    },
    awaitClick: (map) =>
      new Promise<string>((resolve) => {
        pending = { map, resolve };
      }),
    root,
  };
}

export function buildInstallerView(window: Window): InstallerView {
  return mountView(window, installerView);
}
