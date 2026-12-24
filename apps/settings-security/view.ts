// Security settings view, on the sdk/gui toolkit (DOM-free). Hosts three tabs:
//   - Permissions: script-control and "Programs Acting as You" decisions (#66)
//   - File History: what the older versions of files take, and clearing them
//   - Profile Transfer: unified atomic browser profile export and native
//     reauthorization of imported browser folder grants (#2706)

import { signal, computed } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  Box,
  Select,
  Icon,
  EmptyState,
  each,
  accentColor as accent,
  foregroundColor as fg,
  Style,
  TabbedPane,
  Text,
  Frame,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { APPS } from "../../sdk/system/apps.ts";
import {
  inOrder,
  loadDecisions,
  loadPortalDecisions,
  setPermission,
  setProgramDecision,
  type AppDecision,
  type PermValue,
  type ProgramDecision,
} from "./store.ts";
import { buildFileHistoryTab } from "./history-tab.ts";
import { buildProfileTransferTab } from "./profile-tab.ts";

// Registry entries are inferred-typed .js modules keyed by dynamic ids —
// widen once at the boundary.
const APP_META = APPS as Record<string, { label?: string; icon?: string } | undefined>;
type SecurityTab = "permissions" | "history" | "profile";

export interface SecurityView {
  refresh(): Promise<void>;
  selectTab(tab: SecurityTab): void;
  dispose(): void;
}

function securityView(cx: ViewCx): { root: Window } & Omit<SecurityView, "dispose"> {
  const perms = signal<AppDecision[]>([]);
  const kept = signal<ProgramDecision[]>([]);
  const portalKept = signal<ProgramDecision[]>([]);
  const programs = computed(() => inOrder([...kept.get(), ...portalKept.get()]));
  const activeTab = signal<SecurityTab>("permissions");
  const profileTab = buildProfileTransferTab(cx.window);
  const historyTab = buildFileHistoryTab(
    cx.window,
    computed(() => activeTab.get() === "history"),
  );

  // ── shared recipes (the Sharing redesign's header/panel language) ──
  function iconTile(name: string, size: number, iconSize: number): Box {
    return new Box()
      .flexNone()
      .flexRow()
      .justify("center")
      .w(size)
      .h(size)
      .background(accent(0.1))
      .border(accent(0.35))
      .child(new Icon(name).w(iconSize).h(iconSize).foreground(accent(0.9)));
  }

  const hint = (text: string): Text =>
    new Text().size(13).lineHeight(1.45).foreground(fg(0.55)).text(text);

  // Full-bleed panel: Panel window with the horizontal padding moved onto the
  // title/rows/footer, so row hover washes run edge to edge.
  function flushPanel(title: string): Frame {
    const p = new Frame(title).look("panel").padX(0).gap(4);
    p.titleWidget?.padX(10);
    return p;
  }

  // ── data ──
  async function refresh(): Promise<void> {
    // Each is shown as soon as it is there.
    await Promise.allSettled([
      loadDecisions().then((decisions) => {
        perms.set(decisions.apps);
        kept.set(decisions.programs);
      }),
      loadPortalDecisions().then((decisions) => {
        portalKept.set(decisions);
      }),
      profileTab.refresh(),
      historyTab.refresh(),
    ]);
  }

  /** (As it is, when it could not be saved.) */
  async function shownAfter(saving: Promise<void>): Promise<void> {
    try {
      await saving;
    } finally {
      await refresh();
    }
  }

  const choice = (
    value: PermValue,
    save: (value: PermValue | "ask") => Promise<void>,
    onlyNever = false,
  ): Select =>
    new Select([
      ...(onlyNever ? [] : [{ value: "always", label: "Always" }]),
      { value: "never", label: "Never" },
      { value: "ask", label: "Ask" },
    ])
      .flexNone()
      .w(80)
      .value(value)
      .onChange((v) => void shownAfter(save(v as PermValue | "ask")));

  // ── header band ──
  const summaryLine = computed(() => {
    const n = perms.get().length + programs.get().length;
    const pending = profileTab.pendingCount.get();
    const base = !n
      ? "No saved script decisions"
      : n === 1
        ? "1 saved script decision"
        : `${String(n)} saved script decisions`;
    if (!pending) return base;
    return `${base} · ${String(pending)} folder grant${pending === 1 ? "" : "s"} awaiting reauthorization`;
  });

  const header = new Box()
    .flexRow()
    .gap(10)
    .child(iconTile("shield", 40, 22))
    .child(
      new Box()
        .flexCol()
        .gap(3)
        .grow()
        .minW(0)
        .child(new Text().style("bold").size(19).letterSpacing(0.04).text("Security"))
        .child(
          new Text().style("inline").size(13).foreground(fg(0.6)).ellipsis().bindText(summaryLine),
        ),
    );

  // ── script permissions (issue #66) ──
  const permRows = each(
    computed(() =>
      perms.get().length
        ? perms.get()
        : [{ key: " empty", appId: " empty", value: "always" as PermValue }],
    ),
    (perm) =>
      perm.key === " empty"
        ? new EmptyState("No scripts have asked for permission.").padY(8)
        : new Box()
            .flexRow()
            .gap(8)
            .padY(3)
            .padX(10)
            .hover(new Style().background(accent(0.08)))
            .child(
              new Icon((APP_META[perm.appId]?.icon || "px-script").replace(/^px-/, ""))
                .w(16)
                .h(16)
                .foreground(accent(0.8))
                .flexNone(),
            )
            .child(
              new Text()
                .style("inline")
                .grow()
                .foreground(fg(0.95))
                .ellipsis()
                .text(APP_META[perm.appId]?.label || perm.appId),
            )
            .child(choice(perm.value, (value) => setPermission(perm.key, value))),
  )
    .flexCol()
    .gap(2)
    .maxH(220)
    .scrollY();

  const permsPanel = flushPanel("Script Permissions")
    .child(
      hint(
        "Apps that scripts have asked to control. The first control verb " +
          "(launch, quit, tell…) prompts; Always / Never remember the answer, " +
          "“Ask” forgets the saved choice.",
      ).padX(10),
    )
    .child(permRows);

  // ── what programs may do as the user (sign, mail, Nostr, chat, share) ──
  const EMPTY_PROGRAM: ProgramDecision = {
    key: " empty",
    title: "",
    path: "",
    doing: "",
    value: "always",
  };
  const programRows = each(
    computed(() => (programs.get().length ? programs.get() : [EMPTY_PROGRAM])),
    (grant) =>
      grant.key === " empty"
        ? new EmptyState("No program has asked to act as you.").padY(8)
        : new Box()
            .flexRow()
            .gap(8)
            .padY(3)
            .padX(10)
            .hover(new Style().background(accent(0.08)))
            .child(new Icon("script").w(16).h(16).foreground(accent(0.8)).flexNone())
            .child(
              new Box()
                .flexCol()
                .grow()
                .minW(0)
                .child(
                  new Text()
                    .style("inline")
                    .foreground(fg(0.95))
                    .ellipsis()
                    .text(grant.title || grant.path),
                )
                .child(
                  new Text()
                    .style("inline")
                    .size(13)
                    .foreground(fg(0.55))
                    .ellipsis()
                    .text(grant.path ? `${grant.doing} · ${grant.path}` : grant.doing),
                ),
            )
            .child(
              choice(grant.value, (value) => setProgramDecision(grant, value), grant.onlyNever),
            ),
  )
    .flexCol()
    .gap(2)
    .maxH(220)
    .scrollY();

  const programsPanel = flushPanel("Programs Acting as You")
    .child(
      hint(
        "What programs may do as you: sign, send mail, post to Nostr, chat, " +
          "share sessions. Each asks the first time; “Ask” makes it ask again. " +
          "A program with no file yet asks every run. A script or app not written " +
          "on this computer asks before it first runs, and so does a Windows or " +
          "classic Mac program that did not come with Yore.",
      ).padX(10),
    )
    .child(programRows);

  const permissionsBody = new Box()
    .flexCol()
    .gap(10)
    .p(8)
    .grow()
    .minH(0)
    .scrollY()
    .child(permsPanel)
    .child(programsPanel);

  const tabs = new TabbedPane(
    [
      { value: "permissions", label: "Permissions" },
      { value: "history", label: "File History" },
      { value: "profile", label: "Profile Transfer" },
    ],
    { variant: "connected" },
  )
    .grow()
    .minH(0)
    .bindValue(activeTab)
    .onChange((value) => {
      if (value === "permissions" || value === "history" || value === "profile")
        activeTab.set(value);
    })
    .pane("permissions", permissionsBody)
    .pane("history", historyTab.widget)
    .pane("profile", profileTab.widget);

  function selectTab(tab: SecurityTab): void {
    activeTab.set(tab);
  }

  const root = cx.window;
  root
    .title("Security")
    .fill()
    .clip()
    .gap(10)
    .padY(14)
    .padX(14)
    .technicalFont()
    .size(16)
    .foreground(fg(0.9))
    .child(header)
    .child(tabs);

  return { root, refresh, selectTab };
}

export function buildSecurityView(window: Window): SecurityView {
  const {
    handle: { refresh, selectTab },
    dispose,
  } = mountView(window, (cx) => securityView(cx));
  return { refresh, selectTab, dispose };
}
