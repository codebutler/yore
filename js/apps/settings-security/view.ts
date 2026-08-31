// Security settings view, on the sdk/gui toolkit (DOM-free). Currently one
// tenant: the script-permissions table (issue #66) — which apps Wren scripts
// may control, macOS-Automation style. Hoisted out of settings-sharing (it
// was local automation policy living in a network-presence panel); future
// security/privacy controls land here. Same visual language as the Sharing
// redesign: header band with an icon tile + live summary line, full-bleed
// panel rows.

import { signal, computed } from "../../../sdk/gui/reactive.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import {
  RWindow as Window,
  RBox as Box,
  RLabel as Label,
  RSpan as Span,
  RBold as Bold,
  RSelect as Select,
  RIcon as Icon,
  RPanel as Panel,
  REmptyState as EmptyState,
  retainedEach as each,
  rAccent as accent,
  rForeground as fg,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { APPS } from "../../app-registry.ts";
import { loadPermissions, setPermission as storeSetPermission, type PermValue } from "./store.ts";

// Registry entries are inferred-typed .js modules keyed by dynamic ids —
// widen once at the boundary.
const APP_META = APPS as Record<string, { label?: string; icon?: string } | undefined>;
export interface SecurityView {
  refresh(): Promise<void>;
  dispose(): void;
}

function securityView(cx: ViewCx): { root: Window } & Omit<SecurityView, "dispose"> {
  const perms = signal<Array<{ appId: string; value: PermValue }>>([]);

  // ── shared recipes (the Sharing redesign's header/panel language) ──
  function iconTile(name: string, size: number, iconSize: number): Box {
    return new Box()
      .flexNone()
      .flexRow()
      .justify("center")
      .w(size)
      .h(size)
      .bg(accent(0.1))
      .border(accent(0.35))
      .child(new Icon(name).w(iconSize).h(iconSize).color(accent(0.9)));
  }

  const hint = (text: string): Label =>
    new Label().size(13).lineHeight(1.45).color(fg(0.55)).text(text);

  // Full-bleed panel: Panel chrome with the horizontal padding moved onto the
  // title/rows/footer, so row hover washes run edge to edge.
  function flushPanel(title: string): Panel {
    const p = new Panel(title).padX(0).gap(4);
    p.titleWidget?.padX(10);
    return p;
  }

  // ── data ──
  async function refresh(): Promise<void> {
    perms.set(await loadPermissions());
  }

  async function setPermission(appId: string, value: string): Promise<void> {
    await storeSetPermission(appId, value);
    await refresh();
  }

  // ── header band ──
  const summaryLine = computed(() => {
    const n = perms.get().length;
    if (!n) return "No saved script decisions";
    return n === 1
      ? "1 app under a saved script decision"
      : `${n} apps under saved script decisions`;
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
        .child(new Bold().size(19).letterSpacing(0.04).text("Security"))
        .child(new Span().size(13).color(fg(0.6)).ellipsis().bindText(summaryLine)),
    );

  // ── script permissions (issue #66) ──
  const permRows = each(
    computed(() =>
      perms.get().length ? perms.get() : [{ appId: " empty", value: "always" as PermValue }],
    ),
    (perm) =>
      perm.appId === " empty"
        ? new EmptyState("No scripts have asked for permission.").padY(8)
        : new Box()
            .flexRow()
            .gap(8)
            .padY(3)
            .padX(10)
            .hover((s) => s.bg(accent(0.08)))
            .child(
              new Icon((APP_META[perm.appId]?.icon || "px-script").replace(/^px-/, ""))
                .w(16)
                .h(16)
                .color(accent(0.8))
                .flexNone(),
            )
            .child(
              new Span()
                .grow()
                .color(fg(0.95))
                .ellipsis()
                .text(APP_META[perm.appId]?.label || perm.appId),
            )
            .child(
              new Select([
                { value: "always", label: "Always" },
                { value: "never", label: "Never" },
                { value: "ask", label: "Ask" },
              ])
                .flexNone()
                .w(80)
                .value(perm.value)
                .onChange((v) => void setPermission(perm.appId, v)),
            ),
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

  const root = new Window(cx.chrome)
    .title("Security")
    .gap(10)
    .padY(14)
    .padX(14)
    .technicalFont()
    .size(16)
    .w(384)
    .color(fg(0.9))
    .child(header)
    .child(permsPanel);

  return { root, refresh };
}

export function buildSecurityView(chrome: WindowChrome): SecurityView {
  const { refresh, dispose } = mountView(chrome, (cx) => securityView(cx));
  return { refresh, dispose };
}
