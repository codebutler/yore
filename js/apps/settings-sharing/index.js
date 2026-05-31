// Sharing settings. Master enable/disable, computer name (visible to
// peers under /Network), shared-folder list, and a web-serving toggle.
// Writes through js/net-fs/identity.js and triggers a hello re-broadcast
// on hostname save so connected peers pick up the new name immediately.

import { createMutable, onMount } from "solid-js";
import {
  defineApp,
  VStack,
  HStack,
  Box,
  Label,
  Icon,
  Checkbox,
  TextField,
  Button,
  styled,
} from "pc-ui";

import { tooltip } from "../../tooltip.js";
import { createIconSpan } from "../../lib/pc-ui-recipes/icon.js";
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

// Post-pick guard: the picker shows everything; we refuse these
// system/owner-private slots after pick. Paths kept fully qualified so
// a look-alike (e.g. /Work/Desktop) can't accidentally match.
const RESERVED = new Set(["/Home/Trash", "/Home/Desktop"]);
const RESERVED_PREFIXES = ["/Home/Library"];
function isReserved(path) {
  if (RESERVED.has(path)) return true;
  return RESERVED_PREFIXES.some((p) => path === p || path.startsWith(p + "/"));
}

// ── styled() shapes ─────────────────────────────────────────────────────
// Used in 2+ places; lighter than a variant on the widget itself.

// Body wrapper: column flex, share-tech-mono font, narrow fixed width.
const BodyShell = styled(VStack, {
  gap: 10,
  padding: "14px 16px",
  fontFamily: '"Share Tech Mono", "VT323", monospace',
  fontSize: "13px",
  width: "280px",
  color: "rgb(var(--c-fg) / 0.9)",
});

// Blurb paragraph beneath the master + web checkboxes.
const Blurb = styled(Box, {
  opacity: 0.75,
  lineHeight: 1.4,
});

// Form row: label over input(s). Two uses (Computer Name, Shared Folders).
const FormRow = styled(VStack, {
  gap: 4,
});

// Field label above an input.
const FieldLabel = styled(Label, {
  opacity: 0.7,
  fontSize: "12px",
});

// Solid action button (Save / Add Folder…) — accent-tinted bordered button.
const ActionButton = styled(Button, {
  fontFamily: "inherit",
  fontSize: "inherit",
  color: "rgb(var(--c-fg) / 0.9)",
  background: "rgb(var(--c-accent) / 0.08)",
  border: "1px solid rgb(var(--c-accent) / 0.35)",
  padding: "4px 12px",
  cursor: "var(--cursor-pointer)",
  "&:hover": { background: "rgb(var(--c-accent) / 0.18)" },
  "&:disabled": { opacity: 0.45, cursor: "var(--cursor-not-allowed)" },
});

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

  return BodyShell(
    null,

    // Master switch.
    Checkbox({
      checked: () => s.enabled,
      onChange: onToggleEnabled,
      label: "Enable file sharing",
    }),

    // Mixed string+element children under one parent confuse Solid's
    // universal insert (the leading text gets dropped); use innerHTML
    // via a ref so the bolded `/Network` lands intact.
    Blurb({
      ref: (el) => {
        el.innerHTML =
          "When on, peers see your computer in their <b>/Network</b> folder and can browse / drop into the folders below.";
      },
    }),

    // Gated section — dimmed via inline opacity when enabled=false.
    Box(
      {
        style: () => ({
          display: "flex",
          flexDirection: "column",
          gap: 10,
          transition: "opacity 120ms ease",
          opacity: s.enabled ? 1 : 0.45,
        }),
      },

      // Computer name.
      FormRow(
        null,
        FieldLabel({ text: "Computer Name" }),
        HStack(
          { gap: 6 },
          TextField({
            style: {
              flex: 1,
              font: "inherit",
              color: "rgb(var(--c-fg) / 0.95)",
              background: "rgb(var(--c-accent) / 0.06)",
              border: "1px solid rgb(var(--c-accent) / 0.35)",
              padding: "5px 8px",
              outline: "none",
              "&:focus": {
                borderColor: "rgb(var(--c-accent) / 0.7)",
                background: "rgb(var(--c-accent) / 0.12)",
              },
            },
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
          ActionButton({
            style: {
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              width: "28px",
              padding: 0,
              aspectRatio: "1 / 1",
              "& .px-icon": { width: "16px", height: "16px" },
            },
            onClick: shuffleHostname,
            ref: (el) => tooltip(el, "Generate a new name"),
            label: Icon({ name: "reload" }),
          }),
          ActionButton({ onClick: saveHostname, label: "Save" }),
        ),
      ),

      // Shared folders list.
      FormRow(
        null,
        FieldLabel({ text: "Shared Folders" }),
        VStack(
          {
            style: {
              listStyle: "none",
              margin: 0,
              padding: "4px",
              gap: 2,
              maxHeight: "120px",
              overflowY: "auto",
              border: "1px solid rgb(var(--c-accent) / 0.25)",
              background: "rgb(var(--c-accent) / 0.04)",
            },
          },
          () =>
            s.sharedPaths.length === 0
              ? [
                  Box(
                    {
                      style: {
                        fontStyle: "italic",
                        color: "rgb(var(--c-fg) / 0.55)",
                        textAlign: "center",
                        padding: "18px 14px",
                        pointerEvents: "none",
                      },
                    },
                    "No folders shared.",
                  ),
                ]
              : s.sharedPaths.map((p) => renderFolderRow(p, removeFolder)),
        ),
        HStack(
          { justifyContent: "flex-end", gap: 6 },
          ActionButton({ onClick: onAddFolder, label: "Add Folder…" }),
        ),
      ),

      // Status line — always mounted; visibility toggled via the
      // `hidden` attribute so we don't have to deal with the
      // function-children-with-siblings quirk.
      Box(
        {
          style: {
            color: "rgb(var(--c-accent) / 0.95)",
            fontSize: "12px",
            minHeight: "1.2em",
          },
          hidden: () => !s.status,
        },
        () => s.status,
      ),
    ),

    // Divider before the web serving section.
    Box({
      style: {
        borderTop: "1px solid rgb(var(--c-accent) / 0.25)",
        margin: "2px 0",
      },
    }),
    Checkbox({
      checked: () => s.webEnabled,
      onChange: onWebToggle,
      label: "Serve my web site",
    }),
    Blurb({
      ref: (el) => {
        el.innerHTML =
          "When on, peers can browse your site in <b>Surf</b>. Edit its pages in Weave.";
      },
    }),
  );
}

// Folder list row — imperative DOM (one per item, rebuilt on list change).
// Uses Element.style writes for static look + an inline <style> child
// for the hover branch, scoped to the row's class so it doesn't leak.
function renderFolderRow(path, onRemove) {
  const row = document.createElement("div");
  Object.assign(row.style, {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    padding: "2px 4px",
  });
  row.dataset.cbSharingFolder = "1";
  row.onmouseenter = () => {
    row.style.background = "rgb(var(--c-accent) / 0.08)";
  };
  row.onmouseleave = () => {
    row.style.background = "";
  };
  const name = document.createElement("span");
  Object.assign(name.style, {
    flex: "1",
    color: "rgb(var(--c-fg) / 0.95)",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  });
  name.textContent = path;
  const rm = document.createElement("button");
  Object.assign(rm.style, {
    font: "inherit",
    lineHeight: "1",
    color: "rgb(var(--c-fg) / 0.7)",
    background: "transparent",
    border: "1px solid transparent",
    padding: "0 5px",
    cursor: "var(--cursor-pointer)",
  });
  rm.type = "button";
  rm.title = "Stop sharing";
  rm.appendChild(createIconSpan("cancel"));
  rm.onmouseenter = () => {
    rm.style.color = "rgb(var(--c-accent) / 1)";
    rm.style.borderColor = "rgb(var(--c-accent) / 0.5)";
    rm.style.background = "rgb(var(--c-accent) / 0.1)";
  };
  rm.onmouseleave = () => {
    rm.style.color = "rgb(var(--c-fg) / 0.7)";
    rm.style.borderColor = "transparent";
    rm.style.background = "transparent";
  };
  rm.addEventListener("click", () => onRemove(path));
  row.append(name, rm);
  return row;
}

export const { create } = defineApp({
  id: "settings-sharing",
  title: "Sharing",
  size: [380, 460],
  noResize: true,
  noMaximize: true,
  noMinimize: true,
  utility: true,
  component: SettingsSharing,
});
