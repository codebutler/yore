// Saver configuration window — Van/VanX rendering. Lists every entry from
// the registry whose kind is 'wallpaper' or 'saver', with a checkbox for
// inclusion in the idle pool, a timeout selector, and a Preview button.
//
// Config reads/writes flow through the orchestrator
// (`getConfig` / `setConfig` / `previewSaver`), which owns persistence
// to localStorage — this window mirrors orchestrator state into a small
// reactive object and writes back through `setConfig`. Reactive bindings
// (empty-hint visibility, Preview-button disabled state) re-run when the
// fields they read change; the rest is one-shot at build time.

import { van, vanX } from "../../../vendor/van/van.mjs";
import { mountWindow } from "../../app-mount.js";
import { importCss } from "../../css-import.js";
// This window's styles live in the shared cb-screensaver.css. The window is
// isolated, so adopt that sheet into its shadow root instead of relying on
// the global document copy (which can't reach across the boundary).
const styleSheet = importCss(import.meta.url, "../../../css/cb-screensaver.css");
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { APPS, eligibleSaverIds } from "../../app-registry.js";
import { getConfig, setConfig, previewSaver } from "../../screensaver-orchestrator.js";

const { div, span, button, label, input, select, option } = van.tags;

const TIMEOUT_OPTIONS = [
  [15, "15 seconds"],
  [30, "30 seconds"],
  [60, "1 minute"],
  [120, "2 minutes"],
  [300, "5 minutes"],
  [600, "10 minutes"],
  [1800, "30 minutes"],
  [null, "Never"],
];

export function create() {
  let win = null;

  // Eligible saver IDs are static at boot — sort once. The reactive state
  // mirrors only what bindings actually depend on: which checkboxes are on
  // (drives the empty-hint banner) and which radio is selected (drives the
  // Preview button's disabled state).
  const ids = eligibleSaverIds().sort((a, b) => APPS[a].label.localeCompare(APPS[b].label));
  const initialCfg = getConfig();
  const state = vanX.reactive({
    enabled: /** @type {Record<string, boolean>} */ (
      Object.fromEntries(ids.map((id) => [id, initialCfg.enabled[id] !== false]))
    ),
    selectedId: /** @type {string|null} */ (
      ids.find((id) => initialCfg.enabled[id] !== false) ?? null
    ),
  });

  function isVisible() {
    return !!(win && win.isConnected && !win.classList.contains("minimized"));
  }

  async function show() {
    await mountWindow({
      app: "settings-screensaver",
      title: "Screen Saver",
      singleton: true,
      minimized: true,
      noResize: true,
      noMaximize: true,
      isolated: true,
      styles: [styleSheet],
      body: buildBody,
      setup: (w) => {
        win = w;
      },
    });
    showWindowGroup(win);
  }

  function hide() {
    if (win) hideWindowGroup(win);
  }

  function onQuit() {
    win = null;
  }

  function buildBody() {
    const cfg = getConfig();
    return div(
      { class: "settings-screensaver-body" },
      div(
        { class: "row" },
        span("Idle timeout"),
        select(
          {
            onchange: (e) => {
              const raw = e.target.value;
              setConfig({ timeoutSec: raw === "null" ? null : Number(raw) });
            },
          },
          TIMEOUT_OPTIONS.map(([val, optLabel]) =>
            option(
              {
                value: val == null ? "null" : String(val),
                selected: (cfg.timeoutSec ?? null) === val ? "selected" : null,
              },
              String(optLabel),
            ),
          ),
        ),
      ),
      div({ class: "pool" }, ids.map(saverRow)),
      // Reactive `hidden` IDL attr: re-runs when any state.enabled[id] flips.
      // No separate updateEmptyHint() helper / no DOM query.
      div(
        {
          class: "empty-hint",
          hidden: () => (Object.values(state.enabled).some(Boolean) ? "hidden" : null),
        },
        "Enable at least one saver.",
      ),
      div(
        { class: "row" },
        button(
          {
            disabled: () => (state.selectedId === null ? "disabled" : null),
            onclick: () => {
              if (!state.selectedId) return;
              hide();
              previewSaver(state.selectedId);
            },
          },
          "Preview",
        ),
      ),
    );
  }

  function saverRow(id) {
    return label(
      { class: "saver-row" },
      input({
        type: "checkbox",
        checked: state.enabled[id] ? "checked" : null,
        onchange: (e) => {
          state.enabled[id] = e.target.checked;
          setConfig({ enabled: { [id]: e.target.checked } });
        },
      }),
      input({
        type: "radio",
        name: "saver-preview-sel",
        // Radios in the same name= group auto-unchecking each other is enough;
        // we only need an initial-checked attribute on whichever id matched
        // selectedId at build time.
        checked: state.selectedId === id ? "checked" : null,
        onchange: (e) => {
          if (e.target.checked) state.selectedId = id;
        },
      }),
      span(APPS[id].label),
    );
  }

  return { show, hide, isVisible, onQuit };
}
