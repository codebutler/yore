// manager.js — manager-window body rendering: the VM library list and the
// status line. Booting/gallery live in index.js (Task 7) / gallery (Task 6);
// this module just paints rows and reports selection + clicked actions.
import { paintGlyph } from "../../icon-glyph.js";

/** Render the library list (or show the empty placeholder). */
export function renderLibrary(root, { vms, runningIds, selectedId, onSelect }) {
  const list = root.querySelector(".machines-list");
  const empty = root.querySelector(".machines-empty");
  list.innerHTML = "";
  const has = vms.length > 0;
  list.hidden = !has;
  empty.hidden = has;
  for (const vm of vms) {
    const li = document.createElement("li");
    li.dataset.id = vm.id;
    li.classList.toggle("is-selected", vm.id === selectedId);
    const icon = document.createElement("span");
    paintGlyph(icon, "px-monitor");
    const name = document.createElement("span");
    name.className = "machines-vm-name";
    name.textContent = vm.name;
    const status = document.createElement("span");
    status.className = "machines-vm-status";
    status.textContent = runningIds.has(vm.id) ? "Running" : "Powered Off";
    li.append(icon, name, status);
    li.addEventListener("click", () => onSelect(vm.id));
    list.appendChild(li);
  }
  const statusbar = root.querySelector(".machines-status");
  statusbar.textContent = has
    ? `${vms.length} machine${vms.length === 1 ? "" : "s"}`
    : "No machines";
}

export function showGallery(root, show) {
  root.querySelector(".machines-gallery").hidden = !show;
  root.querySelector(".machines-list").hidden = show || !root.querySelector(".machines-list li");
  root.querySelector(".machines-empty").hidden = show || !!root.querySelector(".machines-list li");
}

export function renderGallery(root, { entries, onPick }) {
  const grid = root.querySelector(".machines-gallery");
  grid.innerHTML = "";
  for (const { backendId, profile } of entries) {
    const tile = document.createElement("button");
    tile.className = "machines-tile";
    tile.type = "button";
    const icon = document.createElement("span");
    icon.className = `px-icon ${profile.icon}`;
    const name = document.createElement("span");
    name.textContent = profile.name;
    const desc = document.createElement("span");
    desc.className = "machines-vm-status";
    desc.textContent = profile.description;
    tile.append(icon, name, desc);
    tile.addEventListener("click", () => onPick(backendId, profile));
    grid.appendChild(tile);
  }
}
