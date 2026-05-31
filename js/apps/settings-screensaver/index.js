// Saver configuration window. Lists every entry from the registry whose
// kind is 'wallpaper' or 'saver', with a checkbox for inclusion in the
// idle pool, a radio for "preview this one," and a Preview button.
//
// Config reads/writes flow through the screensaver orchestrator
// (`getConfig` / `setConfig` / `previewSaver`), which owns persistence
// to localStorage — this window is just a view onto orchestrator state.

import { createMutable } from "solid-js";
import {
  defineApp,
  VStack,
  HStack,
  Box,
  Label,
  Button,
  Checkbox,
  Radio,
  Select,
} from "pc-ui";

import { APPS, eligibleSaverIds } from "../../app-registry.js";
import { getConfig, setConfig, previewSaver } from "../../screensaver-orchestrator.js";

// Body chrome — was `.settings-screensaver-body` in cb-screensaver.css.
const bodyStyle = {
  display: "flex",
  flexDirection: "column",
  gap: 12,
  padding: "12px 14px",
  fontFamily: '"Share Tech Mono", "VT323", monospace',
  fontSize: 13,
  minWidth: 280,
  color: "rgb(var(--c-fg) / 0.9)",
};
// Row of label + control (idle timeout, Preview button bar).
const rowStyle = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
};
// Saver list with bounded height + scroll.
const poolStyle = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
  maxHeight: 220,
  overflowY: "auto",
};
// Single saver row (checkbox + radio + label).
const saverRowStyle = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  cursor: "var(--cursor-pointer)",
};

const TIMEOUT_OPTIONS = [
  { value: "15", label: "15 seconds" },
  { value: "30", label: "30 seconds" },
  { value: "60", label: "1 minute" },
  { value: "120", label: "2 minutes" },
  { value: "300", label: "5 minutes" },
  { value: "600", label: "10 minutes" },
  { value: "1800", label: "30 minutes" },
  { value: "null", label: "Never" },
];

function SettingsScreensaver() {
  const cfg = getConfig();
  // Sort the saver list once at mount — eligibleSaverIds is stable
  // unless the app registry changes (which only happens at boot).
  const savers = eligibleSaverIds().sort((a, b) => APPS[a].label.localeCompare(APPS[b].label));

  // Local mirror of orchestrator state so widget reads track via Solid;
  // every mutator writes through setConfig too so persistence stays
  // authoritative.
  const s = createMutable({
    timeoutSec: cfg.timeoutSec,
    enabled: { ...cfg.enabled },
    // Default the preview radio to the first currently-enabled saver,
    // matching the old window's behavior.
    selectedId: savers.find((id) => cfg.enabled[id] !== false) ?? null,
  });

  const onTimeoutChange = (raw) => {
    s.timeoutSec = raw === "null" ? null : Number(raw);
    setConfig({ timeoutSec: s.timeoutSec });
  };
  const onEnabledChange = (id) => (next) => {
    s.enabled[id] = next;
    setConfig({ enabled: { [id]: next } });
    if (!next && s.selectedId === id) s.selectedId = null;
  };
  const onSelectChange = (id) => (next) => {
    if (next) s.selectedId = id;
  };
  const onPreview = () => {
    if (s.selectedId) previewSaver(s.selectedId);
  };
  // Reactive display flag on the always-mounted empty-hint box; flipping
  // a style prop is safe for Solid universal insert in a way that
  // returning null/element from a function child isn't (function
  // children mixed with later static siblings lose markers under the
  // universal renderer). The was-empty-hint accent color + slight fade
  // are baked in here too.
  const hintStyle = () => ({
    color: "rgb(var(--c-accent) / 0.9)",
    opacity: 0.85,
    display: savers.some((id) => s.enabled[id] !== false) ? "none" : "block",
  });
  return VStack(
    { style: bodyStyle },
    HStack(
      { style: rowStyle },
      Label({ text: "Idle timeout" }),
      Select({
        value: () => (s.timeoutSec == null ? "null" : String(s.timeoutSec)),
        options: TIMEOUT_OPTIONS,
        onChange: onTimeoutChange,
      }),
    ),
    VStack(
      { style: poolStyle },
      ...savers.map((id) =>
        HStack(
          { style: saverRowStyle },
          Checkbox({
            checked: () => s.enabled[id] !== false,
            onChange: onEnabledChange(id),
          }),
          Radio({
            name: "saver-preview-sel",
            checked: () => s.selectedId === id,
            onChange: onSelectChange(id),
          }),
          Label({ text: APPS[id].label }),
        ),
      ),
    ),
    Box(hintStyle, Label({ text: "Enable at least one saver." })),
    HStack(
      { style: rowStyle },
      Button({
        label: "Preview",
        onClick: onPreview,
        // Compact button styling to match the original .settings-screensaver-body
        // `button` rule (font: inherit, 4px 8px padding, dimmer accent fill).
        style: {
          font: "inherit",
          color: "rgb(var(--c-fg) / 0.9)",
          background: "rgb(var(--c-accent) / 0.08)",
          border: "1px solid rgb(var(--c-accent) / 0.35)",
          padding: "4px 8px",
          cursor: "var(--cursor-pointer)",
          "&:hover": { background: "rgb(var(--c-accent) / 0.18)" },
        },
      }),
    ),
  );
}

export const { create } = defineApp({
  id: "settings-screensaver",
  title: "Screen Saver",
  size: [320, 380],
  noResize: true,
  noMaximize: true,
  component: SettingsScreensaver,
});
