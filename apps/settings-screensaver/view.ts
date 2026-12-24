import { propertyAt } from "../../sdk/std/record.ts";
// Screen Saver settings view, on the sdk/gui toolkit (DOM-free; its window
// rules are fluent styles here). Lists
// every registry entry eligible as a saver with an inclusion checkbox; clicking
// a row selects it as the Preview target (double-click previews immediately).
// Config reads/writes flow through the orchestrator (`getConfig`/`setIdleTimeout`/`setSaverEnabled`/
// `previewSaver`), which owns persistence — this window is a view onto it.

import { signal, computed } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  Box,
  Button,
  Checkbox,
  Select,
  Icon,
  accentColor as accent,
  foregroundColor as fg,
  transparentColor as transparent,
  Style,
  Text,
  ListView,
  type ListViewRow,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { APPS, eligibleSaverIds } from "../../sdk/system/apps.ts";
import { glyphForApp } from "../../sdk/system/icons.ts";
import {
  asksForPassword,
  getConfig,
  setIdleTimeout,
  setSaverEnabled,
  setSaverLocks,
  previewSaver,
  allowSaver,
} from "../../sdk/system/screensaver.ts";
import { saverOptedOut } from "../../sdk/system/environment.ts";

// The registry is keyed by dynamic app ids — widen once at the boundary
// instead of casting at every lookup.
const APP_LABELS = APPS as Record<string, { label: string }>;
const readConfig = getConfig;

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
  const enabledMap = signal<Partial<Record<string, boolean>>>({});
  const timeoutValue = signal("null");
  const locks = signal(true);
  const anyEnabled = computed(() => Object.values(enabledMap.get()).some(Boolean));

  const labelFor = (id: string): string => {
    const app = APP_LABELS[id];
    if (!app) throw new Error(`Unknown screensaver app: ${id}`);
    return app.label;
  };
  const ids = eligibleSaverIds().sort((a: string, b: string) =>
    labelFor(a).localeCompare(labelFor(b)),
  );

  function refresh(): void {
    const cfg = readConfig();
    const map: Partial<Record<string, boolean>> = {};
    for (const id of ids) map[id] = propertyAt(cfg.enabled, id) !== false;
    enabledMap.set(map);
    // One made from a file that was never asked about is not picked yet: the
    // idle wait passes it over.
    for (const id of ids)
      if (map[id])
        void allowSaver(id, false).then((yes) => {
          if (!yes) enabledMap.set({ ...enabledMap.get(), [id]: false });
        });
    timeoutValue.set(cfg.timeoutSec == null ? "null" : String(cfg.timeoutSec));
    selected.set(ids.find((id) => map[id]) ?? null);
    locks.set(cfg.locks);
  }

  function pick(id: string, on: boolean): void {
    setSaverEnabled(id, on);
    enabledMap.set({ ...enabledMap.get(), [id]: on });
  }

  async function preview(id: string | null): Promise<void> {
    // One made from a file may ask first, while its question can be seen.
    if (!id || !(await allowSaver(id))) return;
    // Don't hide the settings window unless the takeover actually starts —
    // with ?saver=0, previewSaver is a no-op and hiding would leave an empty
    // desktop with no saver and no obvious way back.
    if (!previewSaver(id)) return;
    hooks.requestHide();
  }

  // ── saver pool ──
  function saverRow(id: string, row: ListViewRow): ListViewRow {
    return (
      row
        .leading(
          new Checkbox()
            .bindChecked(computed(() => !!enabledMap.get()[id]))
            .onClick(() => ({ type: "stop-propagation" }))
            .onChange((on) => {
              pick(id, on);
              if (on)
                void allowSaver(id).then((yes) => {
                  if (!yes) pick(id, false);
                });
            }),
        )
        // App-specific extra: a 1px accent ring around the selected row (on top
        // of the row's baked bg wash). `.border("transparent")` at rest reserves
        // the same width so selecting/deselecting doesn't shift layout.
        .border(transparent())
        .selectedStyle(new Style().border(accent(0.45)))
        .child(
          // .px-icon sizes at 1em — pin the box's font-size to 16 so the glyph
          // fills it (the classic CSS forced .px-icon to 16px explicitly).
          new Box()
            .w(16)
            .h(16)
            .size(16)
            .flexNone()
            .child(new Icon(glyphForApp(id) ?? "px-image").w(16).h(16)),
        )
        .child(new Text().grow().text(labelFor(id)))
    );
  }

  const pool = new Box()
    .flexCol()
    .gap(2)
    .maxH(240)
    .minH(0)
    .border(fg(0.15))
    .background(fg(0.03))
    .p(4)
    .child(
      new ListView<string>()
        .noBorder()
        .bindValue(selected)
        .onChange((id) => {
          if (typeof id !== "string") return;
          selected.set(id);
        })
        .onItemDoubleClick((id) => {
          if (typeof id !== "string") return;
          void preview(id);
        })
        .onRowNeeded(({ key, row }) => {
          if (typeof key === "string") saverRow(key, row);
        })
        .rows(ids.map((id: string) => ({ id, label: labelFor(id) })))
        .gap(2)
        .minH(0),
    );

  const poolSection = new Box()
    .flexCol()
    .gap(6)
    .child(new Text().uppercase().letterSpacing(0.06).size(14).opacity(0.6).text("Screen savers"))
    .child(pool)
    .child(
      new Text()
        .foreground(accent(0.9))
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
    .bindEnabled(computed(() => !(selected.get() == null || previewBlocked)))
    .bindOpacity(computed(() => (selected.get() == null || previewBlocked ? 0.5 : 1)))
    .onClick(() => {
      void preview(selected.get());
    });

  const timeoutRow = new Box()
    .flexRow()
    .justify("between")
    .gap(8)
    .child(new Text().style("inline").text("Start after"))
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
          setIdleTimeout(raw === "null" ? null : Number(raw));
        }),
    );

  refresh();

  const root = cx.window;
  root.title("Screen Saver").gap(14).padY(12).padX(14).size(16).minW(300).foreground(fg(0.9));
  root
    .child(poolSection)
    .child(new Box().flexRow().justify("end").gap(8).child(previewBtn))
    .child(timeoutRow);
  if (asksForPassword())
    root.child(
      new Checkbox("Ask for the password after it has played a minute")
        .bindChecked(locks)
        .onChange((on) => {
          locks.set(on);
          setSaverLocks(on);
        }),
    );

  return { root, refresh };
}

export function buildScreensaverView(window: Window, hooks: Hooks): ScreensaverView {
  const {
    handle: { refresh },
    dispose,
  } = mountView(window, (cx) => screensaverView(cx, hooks));
  return { refresh, dispose };
}
