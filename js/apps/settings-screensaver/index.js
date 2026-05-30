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
  importCss,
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

// `.settings-screensaver-body` + .row + .pool + .saver-row + .empty-hint
// live in the shared screensaver sheet — adopt it into this window's
// shadow root so the class-based styling works inside the isolated body.
const styleSheet = importCss(import.meta.url, "../../../css/cb-screensaver.css");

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
  // universal renderer).
  const hintStyle = () => ({
    className: "empty-hint",
    display: savers.some((id) => s.enabled[id] !== false) ? "none" : "block",
  });
  return VStack(
    { className: "settings-screensaver-body" },
    HStack(
      { className: "row" },
      Label({ text: "Idle timeout" }),
      Select({
        value: () => (s.timeoutSec == null ? "null" : String(s.timeoutSec)),
        options: TIMEOUT_OPTIONS,
        onChange: onTimeoutChange,
      }),
    ),
    VStack(
      { className: "pool" },
      ...savers.map((id) =>
        HStack(
          { className: "saver-row" },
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
    HStack({ className: "row" }, Button({ label: "Preview", onClick: onPreview })),
  );
}

export const { create } = defineApp({
  id: "settings-screensaver",
  title: "Screen Saver",
  size: [320, 380],
  noResize: true,
  noMaximize: true,
  styles: [styleSheet],
  component: SettingsScreensaver,
});
