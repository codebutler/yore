// settings-network — virtual-network control panel.
// Enable/disable the vnet bridge, edit gateway/DHCP/DNS config, view
// live link state + DHCP leases. Singleton utility window; no template
// (body built in JS, following the settings-sharing pattern).

import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { on } from "../../bus.js";
import {
  getConfig,
  setConfig,
  enable,
  disable,
  isEnabled,
  getStatus,
  TOPIC_VNET_STATE,
} from "../../vnet/index.js";
import { validateConfig } from "../../vnet/config.js";

export function create() {
  /** @type {HTMLElement | null} */
  let win = null;
  let els = null;
  /** @type {(() => void) | null} */
  let unsubState = null;

  function isVisible() {
    return !!(win && win.isConnected && !win.classList.contains("minimized"));
  }

  async function show() {
    // Fresh `els` per launch — a singleton can be relaunched after
    // maybeQuit (which nulls `els` in onQuit), and buildBody() populates it.
    els = {};
    await mountWindow({
      app: "settings-network",
      title: "Network",
      singleton: true,
      minimized: true,
      utility: true,
      noMinimize: true,
      noMaximize: true,
      noResize: true,
      isolated: true,
      width: 420,
      height: 520,
      styles: [styleSheet],
      body: buildBody,
      setup: wireUp,
    });
    await refresh();
    showWindowGroup(win);
  }

  function hide() {
    if (win) hideWindowGroup(win);
  }

  function onQuit() {
    if (unsubState) {
      unsubState();
      unsubState = null;
    }
    win = null;
    els = null;
  }

  function wireUp(mountedWin) {
    win = mountedWin;
    els.enableToggle.addEventListener("change", onToggleEnabled);
    els.saveBtn.addEventListener("click", onSave);
    els.gwCidrInput.addEventListener("input", onFormInput);
    els.dhcpStartInput.addEventListener("input", onFormInput);
    els.dhcpEndInput.addEventListener("input", onFormInput);
    els.dnsServersInput.addEventListener("input", onFormInput);

    unsubState = on(TOPIC_VNET_STATE, () => renderStatus());
  }

  // ── Body builder ─────────────────────────────────────────────────────

  function buildBody() {
    const root = document.createElement("div");
    root.className = "sn-body";

    // ── Enable/disable row ────────────────────────────────────────────
    const topRow = document.createElement("div");
    topRow.className = "sn-top-row";

    const enableLabel = document.createElement("label");
    enableLabel.className = "sn-enable-label";
    const enableToggle = document.createElement("input");
    enableToggle.type = "checkbox";
    enableToggle.className = "sn-enable-toggle";
    els.enableToggle = enableToggle;
    const enableSpan = document.createElement("span");
    enableSpan.textContent = "Enable virtual network";
    enableLabel.append(enableToggle, enableSpan);
    topRow.appendChild(enableLabel);

    const statusBadge = document.createElement("span");
    statusBadge.className = "sn-status-badge";
    els.statusBadge = statusBadge;
    topRow.appendChild(statusBadge);

    root.appendChild(topRow);

    // ── Config form ───────────────────────────────────────────────────
    const formSection = document.createElement("div");
    formSection.className = "sn-section";

    const sectionTitle = document.createElement("div");
    sectionTitle.className = "sn-section-title";
    sectionTitle.textContent = "Configuration";
    formSection.appendChild(sectionTitle);

    // Gateway CIDR
    formSection.appendChild(
      makeField("Gateway CIDR", (inp) => {
        inp.className = "sn-input";
        inp.type = "text";
        inp.placeholder = "10.0.2.1/24";
        inp.spellcheck = false;
        inp.autocomplete = "off";
        els.gwCidrInput = inp;
      }),
    );

    // DHCP start
    formSection.appendChild(
      makeField("DHCP Start", (inp) => {
        inp.className = "sn-input";
        inp.type = "text";
        inp.placeholder = "10.0.2.100";
        inp.spellcheck = false;
        inp.autocomplete = "off";
        els.dhcpStartInput = inp;
      }),
    );

    // DHCP end
    formSection.appendChild(
      makeField("DHCP End", (inp) => {
        inp.className = "sn-input";
        inp.type = "text";
        inp.placeholder = "10.0.2.200";
        inp.spellcheck = false;
        inp.autocomplete = "off";
        els.dhcpEndInput = inp;
      }),
    );

    // DNS servers (comma-separated)
    formSection.appendChild(
      makeField("DNS Servers", (inp) => {
        inp.className = "sn-input";
        inp.type = "text";
        inp.placeholder = "10.0.2.1";
        inp.spellcheck = false;
        inp.autocomplete = "off";
        els.dnsServersInput = inp;
      }),
    );

    // DNS records (textarea: name=ip per line)
    const dnsRecordsField = document.createElement("div");
    dnsRecordsField.className = "sn-field";
    const dnsRecordsLabel = document.createElement("label");
    dnsRecordsLabel.className = "sn-field-label";
    dnsRecordsLabel.textContent = "DNS Records (name=ip, one per line)";
    const dnsRecordsArea = document.createElement("textarea");
    dnsRecordsArea.className = "sn-textarea";
    dnsRecordsArea.rows = 3;
    dnsRecordsArea.spellcheck = false;
    dnsRecordsArea.placeholder = "gateway.cb=10.0.2.1";
    dnsRecordsArea.addEventListener("input", onFormInput);
    dnsRecordsLabel.setAttribute("for", "sn-dns-records");
    dnsRecordsArea.id = "sn-dns-records";
    els.dnsRecordsArea = dnsRecordsArea;
    dnsRecordsField.append(dnsRecordsLabel, dnsRecordsArea);
    formSection.appendChild(dnsRecordsField);

    // Inline validation error
    const validationMsg = document.createElement("div");
    validationMsg.className = "sn-validation-msg";
    validationMsg.hidden = true;
    els.validationMsg = validationMsg;
    formSection.appendChild(validationMsg);

    // Save button row
    const saveRow = document.createElement("div");
    saveRow.className = "sn-save-row";
    const saveBtn = document.createElement("button");
    saveBtn.className = "sn-btn";
    saveBtn.textContent = "Save";
    els.saveBtn = saveBtn;
    saveRow.appendChild(saveBtn);

    const saveStatus = document.createElement("span");
    saveStatus.className = "sn-save-status";
    saveStatus.hidden = true;
    els.saveStatus = saveStatus;
    saveRow.appendChild(saveStatus);

    formSection.appendChild(saveRow);
    root.appendChild(formSection);

    // ── Live status ───────────────────────────────────────────────────
    const statusSection = document.createElement("div");
    statusSection.className = "sn-section";

    const statusTitle = document.createElement("div");
    statusTitle.className = "sn-section-title";
    statusTitle.textContent = "Status";
    statusSection.appendChild(statusTitle);

    const portsList = document.createElement("div");
    portsList.className = "sn-ports-list";
    els.portsList = portsList;
    statusSection.appendChild(portsList);

    const leasesTitle = document.createElement("div");
    leasesTitle.className = "sn-leases-title";
    leasesTitle.textContent = "DHCP Leases";
    statusSection.appendChild(leasesTitle);

    const leasesTable = document.createElement("table");
    leasesTable.className = "sn-leases-table";
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    for (const col of ["IP", "MAC", "Hostname"]) {
      const th = document.createElement("th");
      th.textContent = col;
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    const tbody = document.createElement("tbody");
    els.leasesTbody = tbody;
    leasesTable.append(thead, tbody);
    statusSection.appendChild(leasesTable);

    root.appendChild(statusSection);

    // ── Status bar ────────────────────────────────────────────────────
    const statusBar = document.createElement("cb-statusbar");
    statusBar.className = "sn-statusbar";
    const statusBarText = document.createElement("span");
    els.statusBarText = statusBarText;
    statusBar.appendChild(statusBarText);
    root.appendChild(statusBar);

    return root;
  }

  /**
   * Helper: create a labeled input field row, calling configureFn(input).
   * @param {string} labelText
   * @param {(inp: HTMLInputElement) => void} configureFn
   */
  function makeField(labelText, configureFn) {
    const field = document.createElement("div");
    field.className = "sn-field";
    const label = document.createElement("label");
    label.className = "sn-field-label";
    label.textContent = labelText;
    const inp = document.createElement("input");
    configureFn(inp);
    field.append(label, inp);
    return field;
  }

  // ── Data helpers ──────────────────────────────────────────────────────

  /** Parse DNS servers input → string[] */
  function parseDnsServers() {
    return els.dnsServersInput.value
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  /** Parse DNS records textarea → { name, ip }[] */
  function parseDnsRecords() {
    return els.dnsRecordsArea.value
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const eqIdx = line.indexOf("=");
        if (eqIdx === -1) return null;
        return { name: line.slice(0, eqIdx).trim(), ip: line.slice(eqIdx + 1).trim() };
      })
      .filter(/** @param {unknown} r */ (r) => r !== null);
  }

  /** Read current form values into a config object */
  function readForm() {
    return {
      gatewayCidr: els.gwCidrInput.value.trim(),
      dhcpStart: els.dhcpStartInput.value.trim(),
      dhcpEnd: els.dhcpEndInput.value.trim(),
      dnsServers: parseDnsServers(),
      dnsRecords: parseDnsRecords(),
    };
  }

  // ── Render helpers ────────────────────────────────────────────────────

  async function refresh() {
    const cfg = getConfig();
    els.gwCidrInput.value = cfg.gatewayCidr;
    els.dhcpStartInput.value = cfg.dhcpStart;
    els.dhcpEndInput.value = cfg.dhcpEnd;
    els.dnsServersInput.value = (cfg.dnsServers || []).join(", ");
    els.dnsRecordsArea.value = (cfg.dnsRecords || []).map((r) => `${r.name}=${r.ip}`).join("\n");
    els.enableToggle.checked = isEnabled();
    clearValidation();
    clearSaveStatus();
    renderStatus();
  }

  function renderStatus() {
    const status = getStatus();
    // Badge
    els.statusBadge.textContent = status.enabled ? "Online" : "Offline";
    els.statusBadge.className = "sn-status-badge " + (status.enabled ? "is-online" : "is-offline");
    // Sync toggle
    els.enableToggle.checked = status.enabled;

    // Ports
    clearChildren(els.portsList);
    if (status.ports.length === 0) {
      const none = document.createElement("span");
      none.className = "sn-no-ports";
      none.textContent = status.enabled ? "No ports attached." : "Network offline.";
      els.portsList.appendChild(none);
    } else {
      for (const p of status.ports) {
        const row = document.createElement("div");
        row.className = "sn-port-row";
        const icon = document.createElement("span");
        icon.className = "px-icon px-ethernet";
        const label = document.createElement("span");
        label.className = "sn-port-label";
        label.textContent = `${p.id}  ${p.mac}`;
        row.append(icon, label);
        els.portsList.appendChild(row);
      }
    }

    // Leases
    clearChildren(els.leasesTbody);
    for (const lease of status.leases) {
      const tr = document.createElement("tr");
      for (const val of [lease.ip, lease.mac, lease.hostname ?? "—"]) {
        const td = document.createElement("td");
        td.textContent = val;
        tr.appendChild(td);
      }
      els.leasesTbody.appendChild(tr);
    }
    if (status.leases.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 3;
      td.className = "sn-leases-empty";
      td.textContent = "No leases.";
      tr.appendChild(td);
      els.leasesTbody.appendChild(tr);
    }

    // Status bar
    const portCount = status.ports.length;
    const leaseCount = status.leases.length;
    els.statusBarText.textContent = status.enabled
      ? `Gateway ${status.gateway} — ${portCount} port${portCount !== 1 ? "s" : ""}, ${leaseCount} lease${leaseCount !== 1 ? "s" : ""}`
      : "Virtual network disabled";
  }

  function clearChildren(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function clearValidation() {
    els.validationMsg.textContent = "";
    els.validationMsg.hidden = true;
  }

  function showValidationError(msg) {
    els.validationMsg.textContent = msg;
    els.validationMsg.hidden = false;
  }

  function clearSaveStatus() {
    els.saveStatus.textContent = "";
    els.saveStatus.hidden = true;
  }

  function showSaveStatus(msg) {
    els.saveStatus.textContent = msg;
    els.saveStatus.hidden = false;
  }

  // ── Event handlers ────────────────────────────────────────────────────

  async function onToggleEnabled() {
    const next = els.enableToggle.checked;
    try {
      if (next) {
        await enable();
      } else {
        await disable();
      }
    } catch (err) {
      // Revert toggle on failure
      els.enableToggle.checked = !next;
      showValidationError(err instanceof Error ? err.message : String(err));
    }
  }

  function onFormInput() {
    // Live validate as the user types — show error but don't block.
    clearSaveStatus();
    const cfg = readForm();
    const v = validateConfig(cfg);
    if (!v.ok) {
      showValidationError(v.error);
    } else {
      clearValidation();
    }
  }

  async function onSave() {
    clearValidation();
    clearSaveStatus();
    const cfg = readForm();
    const v = validateConfig(cfg);
    if (!v.ok) {
      showValidationError(v.error);
      return;
    }
    try {
      await setConfig(cfg);
      showSaveStatus("Saved.");
    } catch (err) {
      showValidationError(err instanceof Error ? err.message : String(err));
    }
  }

  return { show, hide, isVisible, onQuit };
}
