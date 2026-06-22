// manager.js — rendering for the VirtualBox-style manager window: the left
// sidebar VM list (icon + name + power state), the right details pane
// (General / System sections + a preview thumbnail), and the searchable
// new-machine gallery (rendered into a modal window body). Pure DOM painters;
// index.js owns state, booting, and persistence.
import { BACKEND_LABELS } from "./backends/registry.js";

const MB = 1024 * 1024;

function fmtMem(bytes) {
  if (!bytes) return "—";
  if (bytes >= 1024 * MB) return `${(bytes / (1024 * MB)).toFixed(bytes % (1024 * MB) ? 1 : 0)} GB`;
  return `${Math.round(bytes / MB)} MB`;
}

/** Human-readable boot source from a v86 config blob. */
function bootSource(config) {
  if (config.fda) return "Floppy";
  if (config.cdrom) return "CD/DVD-ROM";
  if (config.hda) return "Hard Disk";
  if (config.bzimage || config.multiboot) return "Kernel (direct)";
  if (config.filesystem) return "9p root filesystem";
  if (config.state) return "Saved state";
  return "—";
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/**
 * Render the sidebar VM list. `vms` items are enriched with `icon` + `osName`
 * (resolved from the backend catalog by index.js).
 */
export function renderLibrary(root, { vms, runningIds, selectedId, onSelect }) {
  const list = root.querySelector(".machines-list");
  const empty = root.querySelector(".machines-empty");
  list.innerHTML = "";
  empty.hidden = vms.length > 0;
  for (const vm of vms) {
    const running = runningIds.has(vm.id);
    const li = el("li");
    li.dataset.id = vm.id;
    li.classList.toggle("is-selected", vm.id === selectedId);

    li.appendChild(el("span", `px-icon ${vm.icon || "px-monitor"} vm-os-icon`));
    li.appendChild(el("span", "vm-name", vm.name));

    const state = el("span", `vm-state ${running ? "is-running" : ""}`);
    state.appendChild(el("span", `px-icon ${running ? "px-play" : "px-power"}`));
    state.appendChild(el("span", null, running ? "Running" : "Powered Off"));
    li.appendChild(state);

    li.addEventListener("click", () => onSelect(vm.id));
    list.appendChild(li);
  }

  const sb = root.querySelector(".machines-status");
  sb.textContent = vms.length
    ? `${vms.length} machine${vms.length === 1 ? "" : "s"}`
    : "No machines";
}

/** Render the right-hand details pane for the selected VM (or clear it). */
export function renderDetails(root, sel) {
  const body = root.querySelector(".machines-detail-body");
  const empty = root.querySelector(".machines-detail-empty");
  if (!sel) {
    body.hidden = true;
    empty.hidden = false;
    return;
  }
  const { vm, profile, running } = sel;
  const c = profile?.config || {};
  empty.hidden = true;
  body.hidden = false;
  body.innerHTML = "";

  const sections = el("div", "detail-sections");
  sections.appendChild(
    section("General", "px-info-box", [
      ["Name", vm.name],
      ["Operating System", profile ? profile.name : "Unknown"],
      ["State", running ? "Running" : "Powered Off"],
    ]),
  );
  const backendLabel = BACKEND_LABELS[vm.backendId] ?? vm.backendId;
  // The System section is backend-specific — v86 exposes memory/boot config;
  // Mini vMac is a fixed-spec Mac Plus, so show machine/display instead of the
  // (absent) v86 fields.
  const systemRows =
    vm.backendId === "minivmac"
      ? [
          ["Machine", "Macintosh Plus"],
          ["Display", "512×342 · 1-bit"],
          ["Backend", backendLabel],
        ]
      : [
          ["Base Memory", fmtMem(c.memory_size)],
          ["Video Memory", fmtMem(c.vga_memory_size)],
          ["Boot Source", bootSource(c)],
          ["Backend", backendLabel],
        ];
  sections.appendChild(section("System", "px-cpu", systemRows));

  const preview = el("div", "detail-preview");
  const head = el("h3", null);
  head.appendChild(el("span", "px-icon px-monitor"));
  head.appendChild(el("span", null, "Preview"));
  head.style.cssText = "display:flex;gap:6px;align-items:center;margin:0 0 6px;font-size:0.95em;";
  preview.append(head, el("div", "preview-frame", vm.name));

  body.append(sections, preview);
}

function section(title, icon, rows) {
  const sec = el("div", "detail-section");
  const h = el("h3");
  h.appendChild(el("span", `px-icon ${icon}`));
  h.appendChild(el("span", null, title));
  sec.appendChild(h);
  const dl = el("dl", "detail-rows");
  for (const [k, v] of rows) {
    dl.appendChild(el("dt", null, k));
    dl.appendChild(el("dd", null, v));
  }
  sec.appendChild(dl);
  return sec;
}

/**
 * Populate the gallery: a search box + a tile grid. `entries` are
 * `{ backendId, profile }`. Clicking a tile SELECTS it (highlighted) and calls
 * `onSelect(entry)`; double-clicking selects then `onConfirm(entry)` (same as
 * picking + OK). `onSelect(null)` fires when the selection is filtered away.
 */
export function renderGallery(root, { entries, onSelect, onConfirm }) {
  const grid = root.querySelector(".gallery-grid");
  const search = root.querySelector(".gallery-search");
  const count = root.querySelector(".gallery-count");
  grid.innerHTML = "";

  let selected = null;
  const select = (tile, entry) => {
    if (selected) selected.classList.remove("is-selected");
    selected = tile;
    if (tile) tile.classList.add("is-selected");
    onSelect?.(entry || null);
  };

  const tiles = entries.map((entry) => {
    const { profile } = entry;
    const tile = el("button", "machines-tile");
    tile.type = "button";
    tile.dataset.search = `${profile.name} ${profile.description}`.toLowerCase();
    tile.appendChild(el("span", `px-icon ${profile.icon}`));
    tile.appendChild(el("span", "tile-name", profile.name));
    tile.appendChild(el("span", "tile-desc", profile.description));
    tile.addEventListener("click", () => select(tile, entry));
    tile.addEventListener("dblclick", () => {
      select(tile, entry);
      onConfirm?.(entry);
    });
    grid.appendChild(tile);
    return tile;
  });

  const applyFilter = () => {
    const q = search.value.trim().toLowerCase();
    let shown = 0;
    for (const t of tiles) {
      const match = !q || t.dataset.search.includes(q);
      t.hidden = !match;
      if (match) shown++;
    }
    // If the current selection was filtered out, clear it.
    if (selected && selected.hidden) select(null, null);
    count.textContent = `${shown} system${shown === 1 ? "" : "s"}`;
  };
  search.addEventListener("input", applyFilter);
  applyFilter();
}
