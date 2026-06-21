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
