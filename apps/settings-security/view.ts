// Security settings view, on the sdk/gui toolkit (DOM-free). Currently one
// tenant: the script-permissions table (issue #66) — which apps Wren scripts
// may control, macOS-Automation style. Hoisted out of settings-sharing (it
// was local automation policy living in a network-presence panel); future
// security/privacy controls land here. Same visual language as the Sharing
// redesign: header band with an icon tile + live summary line, full-bleed
// panel rows.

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
  Text,
  Frame,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { APPS } from "../../sdk/system/apps.ts";
import {
  loadDecisions,
  setPermission as storeSetPermission,
  type AppDecision,
  type PermValue,
  type ProgramDecision,
} from "./store.ts";

// Registry entries are inferred-typed .js modules keyed by dynamic ids —
// widen once at the boundary.
const APP_META = APPS as Record<string, { label?: string; icon?: string } | undefined>;
export interface SecurityView {
  refresh(): Promise<void>;
  dispose(): void;
}

function securityView(cx: ViewCx): { root: Window } & Omit<SecurityView, "dispose"> {
  const perms = signal<AppDecision[]>([]);
  const programs = signal<ProgramDecision[]>([]);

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
    const { apps, programs: acting } = await loadDecisions();
    perms.set(apps);
    programs.set(acting);
  }

  async function setPermission(key: string, value: string): Promise<void> {
    await storeSetPermission(key, value as PermValue | "ask");
    await refresh();
  }

  const choice = (key: string, value: PermValue): Select =>
    new Select([
      { value: "always", label: "Always" },
      { value: "never", label: "Never" },
      { value: "ask", label: "Ask" },
    ])
      .flexNone()
      .w(80)
      .value(value)
      .onChange((v) => void setPermission(key, v));

  // ── header band ──
  const summaryLine = computed(() => {
    const n = perms.get().length + programs.get().length;
    if (!n) return "No saved script decisions";
    return n === 1 ? "1 saved script decision" : `${String(n)} saved script decisions`;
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
            .child(choice(perm.key, perm.value)),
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
            .child(choice(grant.key, grant.value)),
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
          "A program with no file yet asks every run.",
      ).padX(10),
    )
    .child(programRows);

  const root = cx.window;
  root
    .title("Security")
    .gap(10)
    .padY(14)
    .padX(14)
    .technicalFont()
    .size(16)
    .w(384)
    .foreground(fg(0.9))
    .child(header)
    .child(permsPanel)
    .child(programsPanel);

  return { root, refresh };
}

export function buildSecurityView(window: Window): SecurityView {
  const {
    handle: { refresh },
    dispose,
  } = mountView(window, (cx) => securityView(cx));
  return { refresh, dispose };
}
