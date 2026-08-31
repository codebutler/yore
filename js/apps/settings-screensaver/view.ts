// Screen Saver settings view, on the sdk/gui toolkit (DOM-free; the shared
// css/yore-screensaver.css window rules moved in here as fluent styles). Lists
// every registry entry eligible as a saver with an inclusion checkbox; clicking
// a row selects it as the Preview target (double-click previews immediately).
// Config reads/writes flow through the orchestrator (`getConfig`/`setConfig`/
// `previewSaver`), which owns persistence — this window is a view onto it.

import { signal, computed } from "../../../sdk/gui/reactive.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import {
  RWindow as Window,
  RBox as Box,
  RLabel as Label,
  RSpan as Span,
  RButton as Button,
  RCheckbox as Checkbox,
  RSelect as Select,
  RIcon as Icon,
  RListRow as ListRow,
  rAccent as accent,
  rForeground as fg,
  rTransparent as transparent,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { APPS, eligibleSaverIds } from "../../app-registry.ts";
import { glyphForApp } from "../../icon-glyph.ts";
import { getConfig, setConfig, previewSaver } from "../../screensaver-orchestrator.ts";
import { saverOptedOut } from "../../boot-flags.ts";

// The registry/orchestrator are inferred-typed .js modules keyed by dynamic app
// ids — widen once at the boundary instead of casting at every lookup.
const APP_LABELS = APPS as Record<string, { label: string }>;
interface SaverConfig {
  timeoutSec: number | null;
  enabled: Record<string, boolean>;
}
const readConfig = (): SaverConfig => getConfig() as SaverConfig;

const TIMEOUT_OPTIONS: ReadonlyArray<[number | null, string]> = [
  [15, "15 seconds"],
  [30, "30 seconds"],
  [60, "1 minute"],
  [120, "2 minutes"],
  [300, "5 minutes"],
  [600, "10 minutes"],
  [1800, "30 minutes"],
  [null, "Never"],
];

export interface ScreensaverView {
  refresh(): void;
  dispose(): void;
}

interface Hooks {
  // Preview needs the settings window out of the way first; the app instance
  // wires this to its own hide().
  requestHide(): void;
}

function screensaverView(
  cx: ViewCx,
  hooks: Hooks,
): { root: Window } & Omit<ScreensaverView, "dispose"> {
  // ── state (mirrors orchestrator config; refresh() re-reads it) ──
  const selected = signal<string | null>(null);
  const enabledMap = signal<Record<string, boolean>>({});
  const timeoutValue = signal("null");
  const anyEnabled = computed(() => Object.values(enabledMap.get()).some(Boolean));

  const ids = eligibleSaverIds().sort((a: string, b: string) =>
    APP_LABELS[a].label.localeCompare(APP_LABELS[b].label),
  );

  function refresh(): void {
    const cfg = readConfig();
    const map: Record<string, boolean> = {};
    for (const id of ids) map[id] = cfg.enabled[id] !== false;
    enabledMap.set(map);
    timeoutValue.set(cfg.timeoutSec == null ? "null" : String(cfg.timeoutSec));
    selected.set(ids.find((id) => map[id]) ?? null);
  }

  function preview(id: string | null): void {
    if (!id) return;
    // Don't hide the settings window unless the takeover actually starts —
    // with ?saver=0, previewSaver is a no-op and hiding would leave an empty
    // desktop with no saver and no obvious way back.
    if (!previewSaver(id)) return;
    hooks.requestHide();
  }

  // ── saver pool ──
  function saverRow(id: string): ListRow {
    const isSelected = computed(() => selected.get() === id);
    return (
      new ListRow({
        leading: new Checkbox()
          .bindChecked(computed(() => !!enabledMap.get()[id]))
          .onClick(() => ({ type: "stop-propagation" }))
          .onChange((on) => {
            setConfig({ enabled: { [id]: on } });
            enabledMap.set({ ...enabledMap.get(), [id]: on });
          }),
        selected: isSelected,
        onClick: () => selected.set(id),
      })
        // App-specific extra: a 1px accent ring around the selected row (on top
        // of ListRow's baked bg wash). `.border("transparent")` at rest reserves
        // the same width so selecting/deselecting doesn't shift layout.
        .border(transparent())
        .selected(isSelected, (s) => s.border(accent(0.45)))
        .onDoubleClick(() => preview(id))
        .child(
          // .px-icon sizes at 1em — pin the box's font-size to 16 so the glyph
          // fills it (the classic CSS forced .px-icon to 16px explicitly).
          new Box()
            .w(16)
            .h(16)
            .size(16)
            .flexNone()
            .child(new Icon((glyphForApp(id) || "px-image").replace(/^px-/, "")).w(16).h(16)),
        )
        .child(new Label().grow().text(APP_LABELS[id].label))
    );
  }

  const pool = new Box()
    .flexCol()
    .gap(2)
    .maxH(240)
    .scrollY()
    .border(fg(0.15))
    .bg(fg(0.03))
    .p(4)
    .children(ids.map(saverRow));

  const poolSection = new Box()
    .flexCol()
    .gap(6)
    .child(new Label().uppercase().letterSpacing(0.06).size(14).opacity(0.6).text("Screen savers"))
    .child(pool)
    .child(
      new Label()
        .color(accent(0.9))
        .opacity(0.85)
        .size(16)
        .text("Enable at least one saver to run when idle.")
        .bindVisible(computed(() => !anyEnabled.get())),
    );

  // ── preview + timeout rows ──
  // Standard tinted secondary face (Button.tint()).
  const previewBlocked = saverOptedOut();
  const previewBtn = new Button()
    .text("Preview")
    .tint()
    .bindDisabled(computed(() => selected.get() == null || previewBlocked))
    .bindOpacity(computed(() => (selected.get() == null || previewBlocked ? 0.5 : 1)))
    .onClick(() => preview(selected.get()));

  const timeoutRow = new Box()
    .flexRow()
    .justify("between")
    .gap(8)
    .child(new Span().text("Start after"))
    .child(
      new Select(
        TIMEOUT_OPTIONS.map(([val, label]) => ({
          value: val == null ? "null" : String(val),
          label,
        })),
      )
        .bindValue(timeoutValue)
        .onChange((raw) => {
          timeoutValue.set(raw);
          setConfig({ timeoutSec: raw === "null" ? null : Number(raw) });
        }),
    );

  refresh();

  const root = new Window(cx.chrome)
    .title("Screen Saver")
    .gap(14)
    .padY(12)
    .padX(14)
    .size(16)
    .minW(300)
    .color(fg(0.9))
    .child(poolSection)
    .child(new Box().flexRow().justify("end").gap(8).child(previewBtn))
    .child(timeoutRow);

  return { root, refresh };
}

export function buildScreensaverView(chrome: WindowChrome, hooks: Hooks): ScreensaverView {
  const { refresh, dispose } = mountView(chrome, (cx) => screensaverView(cx, hooks));
  return { refresh, dispose };
}
