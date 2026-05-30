// Sharing settings. Master enable/disable, computer name (visible to
// peers under /Network), shared-folder list, and a web-serving toggle.
// Writes through js/net-fs/identity.js and triggers a hello re-broadcast
// on hostname save so connected peers pick up the new name immediately.

import { createMutable, onMount } from "solid-js";
import {
  defineApp,
  importCss,
  VStack,
  HStack,
  Box,
  Label,
  Checkbox,
  TextField,
  Container,
  Span,
  Button,
  List,
  ListItem,
} from "pc-ui";

import { tooltip } from "../../tooltip.js";
import {
  getIdentity,
  setHostname,
  getSharedPaths,
  setSharedPaths,
  getSharingEnabled,
  setSharingEnabled,
} from "../../net-fs/identity.js";
import { randomHostname } from "../../net-fs/hostnames.js";
import { broadcastHello, isStarted } from "../../net-fs/lobby.js";
import { invalidate as vfsInvalidate } from "../../vfs/index.js";
import { pickPath } from "../../file-picker.js";
import { getServingEnabledSync, setServingEnabled } from "../../net-web/config.js";

const styleSheet = importCss(import.meta.url, "./style.css");

// Post-pick guard: the picker shows everything; we refuse these
// system/owner-private slots after pick. Paths kept fully qualified so
// a look-alike (e.g. /Work/Desktop) can't accidentally match.
const RESERVED = new Set(["/Home/Trash", "/Home/Desktop"]);
const RESERVED_PREFIXES = ["/Home/Library"];
function isReserved(path) {
  if (RESERVED.has(path)) return true;
  return RESERVED_PREFIXES.some((p) => path === p || path.startsWith(p + "/"));
}

function SettingsSharing() {
  const s = createMutable({
    enabled: false,
    hostname: "", // current input value (uncommitted)
    sharedPaths: /** @type {string[]} */ ([]),
    webEnabled: getServingEnabledSync(),
    status: "",
  });

  // Initial async load — identity + sharing flag come from IDB; the rest
  // is sync.
  onMount(async () => {
    const id = await getIdentity();
    s.hostname = id.hostname;
    s.enabled = await getSharingEnabled();
    s.sharedPaths = await getSharedPaths();
  });

  function setStatus(text) {
    s.status = text || "";
  }

  async function onToggleEnabled(next) {
    s.enabled = next;
    await setSharingEnabled(next);
    setStatus(next ? "Sharing on." : "Sharing off.");
  }

  function shuffleHostname() {
    s.hostname = randomHostname();
    setStatus("");
  }

  async function saveHostname() {
    const next = s.hostname.trim();
    if (!next) {
      setStatus("Name cannot be empty.");
      return;
    }
    const id = await getIdentity();
    if (next !== id.hostname) {
      await setHostname(next);
      if (isStarted()) broadcastHello();
      vfsInvalidate("/Network");
    }
    setStatus("Saved.");
  }

  async function onAddFolder() {
    const picked = await pickPath({
      title: "Add Shared Folder",
      mode: "directory",
      startPath: "/Home",
      okLabel: "Share",
    });
    if (!picked) return;
    if (isReserved(picked)) {
      setStatus("Can't share " + picked + ".");
      return;
    }
    if (s.sharedPaths.includes(picked)) {
      setStatus("Already shared.");
      return;
    }
    const next = [...s.sharedPaths, picked];
    await setSharedPaths(next);
    s.sharedPaths = next;
    if (isStarted()) broadcastHello();
    vfsInvalidate("/Home");
    vfsInvalidate("/Home/Desktop");
    vfsInvalidate("/Network");
    setStatus("Added " + picked + ".");
  }

  async function removeFolder(path) {
    const next = s.sharedPaths.filter((p) => p !== path);
    await setSharedPaths(next);
    s.sharedPaths = next;
    if (isStarted()) broadcastHello();
    vfsInvalidate("/Home");
    vfsInvalidate("/Home/Desktop");
    vfsInvalidate("/Network");
    setStatus("Removed " + path + ".");
  }

  function onWebToggle(next) {
    s.webEnabled = next;
    setServingEnabled(next);
    setStatus(next ? "Web site on." : "Web site off.");
  }

  // ── Tree ─────────────────────────────────────────────────────────────

  return VStack(
    { className: "settings-sharing-body" },

    // Master switch.
    Checkbox({
      checked: () => s.enabled,
      onChange: onToggleEnabled,
      label: "Enable file sharing",
    }),

    // Mixed string+element children under one parent confuse Solid's
    // universal insert (the leading text gets dropped); use innerHTML
    // via a ref so the bolded `/Network` lands intact.
    Container({
      class: "cb-sharing-blurb",
      ref: (el) => {
        el.innerHTML =
          "When on, peers see your computer in their <b>/Network</b> folder and can browse / drop into the folders below.";
      },
    }),

    // Gated section — dimmed via CSS when enabled=false.
    Box(
      { style: () => ({ className: `cb-sharing-gated${s.enabled ? "" : " is-disabled"}` }) },

      // Computer name.
      Box(
        { className: "cb-sharing-row" },
        Label({ text: "Computer Name", className: "cb-sharing-label" }),
        HStack(
          { className: "cb-sharing-host-input-row" },
          TextField({
            className: "cb-sharing-hostname",
            maxLength: 64,
            value: () => s.hostname,
            onInput: (v) => (s.hostname = v),
            onKeyDown: (e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                saveHostname();
              }
            },
          }),
          Button({
            className: "cb-sharing-shuffle",
            onClick: shuffleHostname,
            ref: (el) => tooltip(el, "Generate a new name"),
            label: Span({ class: "px-icon px-reload" }),
          }),
          Button({ className: "cb-sharing-save", onClick: saveHostname, label: "Save" }),
        ),
      ),

      // Shared folders list.
      Box(
        { className: "cb-sharing-row" },
        Label({ text: "Shared Folders", className: "cb-sharing-label" }),
        List({ class: "cb-sharing-folders" }, () =>
          s.sharedPaths.length === 0
            ? [ListItem({ class: "empty-state cb-sharing-folder-empty" }, "No folders shared.")]
            : s.sharedPaths.map((p) => renderFolderRow(p, removeFolder)),
        ),
        Box(
          { className: "cb-sharing-add-row" },
          Button({
            className: "cb-sharing-add-btn",
            onClick: onAddFolder,
            label: "Add Folder…",
          }),
        ),
      ),

      // Status line — always mounted; visibility toggled via the
      // `hidden` attribute so we don't have to deal with the
      // function-children-with-siblings quirk.
      Container(
        {
          class: "cb-sharing-status",
          hidden: () => !s.status,
        },
        () => s.status,
      ),
    ),

    // Web serving section.
    Box({ className: "cb-sharing-divider" }),
    Checkbox({
      checked: () => s.webEnabled,
      onChange: onWebToggle,
      label: "Serve my web site",
    }),
    Container({
      class: "cb-sharing-blurb",
      ref: (el) => {
        el.innerHTML =
          "When on, peers can browse your site in <b>Surf</b>. Edit its pages in Weave.";
      },
    }),
  );
}

function renderFolderRow(path, onRemove) {
  const li = document.createElement("li");
  li.className = "cb-sharing-folder-row";
  const name = document.createElement("span");
  name.className = "cb-sharing-folder-name";
  name.textContent = path;
  const rm = document.createElement("button");
  rm.className = "cb-sharing-folder-rm";
  rm.type = "button";
  rm.title = "Stop sharing";
  rm.innerHTML = '<span class="px-icon px-cancel"></span>';
  rm.addEventListener("click", () => onRemove(path));
  li.append(name, rm);
  return li;
}

export const { create } = defineApp({
  id: "settings-sharing",
  title: "Sharing",
  size: [380, 460],
  noResize: true,
  noMaximize: true,
  noMinimize: true,
  utility: true,
  styles: [styleSheet],
  component: SettingsSharing,
});
