// settings-network — virtual-network control panel.
// XP-style "Internet Protocol (TCP/IP) Properties" layout.
// Tabs: General (IP address + DNS group boxes) and DHCP (server range + DNS records + Status).
// Enable checkbox + Online/Offline badge above the tabs.
// Bottom button row: Advanced… / OK / Cancel.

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
import { validateConfig, parseCidr } from "../../vnet/config.js";

/** Convert a dotted-quad subnet mask to a prefix length. */
function maskToPrefix(dottedMask) {
  const parts = dottedMask.split(".").map(Number);
  let bits = 0;
  for (const p of parts) {
    let b = p;
    while (b & 0x80) {
      bits++;
      b = (b << 1) & 0xff;
    }
  }
  return bits;
}

/**
 * Build a four-octet IP input widget.
 * @param {string} initial  dotted-quad, e.g. "10.0.2.1"
 * @returns {{ el: HTMLElement, getValue(): string, setValue(s: string): void }}
 */
function makeIpInput(initial) {
  const wrap = document.createElement("span");
  wrap.className = "sn-ip-input";

  const octets = ["", "", "", ""].map((_, i) => {
    const inp = document.createElement("input");
    inp.type = "text";
    inp.inputMode = "numeric";
    inp.maxLength = 3;
    inp.className = "sn-octet";
    inp.setAttribute("aria-label", `octet ${i + 1}`);
    // Auto-advance on dot or when 3 digits typed
    inp.addEventListener("keydown", (e) => {
      if (e.key === ".") {
        e.preventDefault();
        const next = wrap.querySelectorAll(".sn-octet")[i + 1];
        if (next) /** @type {HTMLInputElement} */ (next).focus();
      }
    });
    inp.addEventListener("input", () => {
      const v = inp.value.replace(/\D/g, "");
      inp.value = v;
      if (v.length === 3) {
        const next = wrap.querySelectorAll(".sn-octet")[i + 1];
        if (next) /** @type {HTMLInputElement} */ (next).focus();
      }
    });
    return inp;
  });

  octets.forEach((inp, i) => {
    wrap.appendChild(inp);
    if (i < 3) {
      const dot = document.createElement("span");
      dot.className = "sn-ip-dot";
      dot.textContent = ".";
      wrap.appendChild(dot);
    }
  });

  function getValue() {
    return octets.map((o) => o.value || "0").join(".");
  }

  function setValue(s) {
    const parts = String(s).split(".");
    octets.forEach((inp, i) => {
      inp.value = parts[i] !== undefined ? parts[i] : "";
    });
  }

  setValue(initial || "");
  return { el: wrap, getValue, setValue };
}

export function create() {
  /** @type {HTMLElement | null} */
  let win = null;
  let els = /** @type {Record<string, any>} */ ({});
  /** @type {(() => void) | null} */
  let unsubState = null;

  // IP input instances (set during buildBody)
  let ipInput = /** @type {ReturnType<makeIpInput>} */ (/** @type {unknown} */ (null));
  let subnetMaskInput = /** @type {ReturnType<makeIpInput>} */ (/** @type {unknown} */ (null));
  let preferredDnsInput = /** @type {ReturnType<makeIpInput>} */ (/** @type {unknown} */ (null));
  let alternateDnsInput = /** @type {ReturnType<makeIpInput>} */ (/** @type {unknown} */ (null));
  let dhcpStartInput = /** @type {ReturnType<makeIpInput>} */ (/** @type {unknown} */ (null));
  let dhcpEndInput = /** @type {ReturnType<makeIpInput>} */ (/** @type {unknown} */ (null));

  function isVisible() {
    return !!(win && win.isConnected && !win.classList.contains("minimized"));
  }

  async function show() {
    els = {};
    await mountWindow({
      app: "settings-network",
      title: "TCP/IP",
      singleton: true,
      minimized: true,
      utility: true,
      noMinimize: true,
      noMaximize: true,
      noResize: true,
      isolated: true,
      width: 440,
      height: 500,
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
    els = {};
  }

  function wireUp(mountedWin) {
    win = mountedWin;
    els.enableToggle.addEventListener("change", onToggleEnabled);
    els.okBtn.addEventListener("click", onOk);
    els.cancelBtn.addEventListener("click", onCancel);
    els.advancedBtn.addEventListener("click", onAdvanced);

    // Tab switching
    els.tabsEl.addEventListener("tab-change", (/** @type {CustomEvent} */ e) => {
      const val = e.detail.value;
      for (const panel of els.panels) {
        panel.hidden = panel.dataset.tab !== val;
      }
    });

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

    // ── Tabs ──────────────────────────────────────────────────────────
    const tabsEl = document.createElement("cb-tabs");
    els.tabsEl = tabsEl;

    const tabGeneral = document.createElement("cb-tab");
    tabGeneral.setAttribute("value", "general");
    tabGeneral.setAttribute("active", "");
    tabGeneral.textContent = "General";
    tabsEl.appendChild(tabGeneral);

    const tabDhcp = document.createElement("cb-tab");
    tabDhcp.setAttribute("value", "dhcp");
    tabDhcp.textContent = "DHCP";
    tabsEl.appendChild(tabDhcp);

    root.appendChild(tabsEl);

    // ── General tab panel ─────────────────────────────────────────────
    const generalPanel = document.createElement("div");
    generalPanel.className = "sn-tab-panel";
    generalPanel.dataset.tab = "general";

    // Group: IP address
    const ipGroup = makeGroupBox("IP address");

    const ipRadioDisabled = makeRadioRow("Obtain an IP address automatically", true, false);
    const ipRadioFixed = makeRadioRow("Use the following IP address:", true, true);
    ipGroup.append(ipRadioDisabled, ipRadioFixed);

    ipInput = makeIpInput("0.0.0.0");
    subnetMaskInput = makeIpInput("0.0.0.0");

    const ipAligned = makeAlignedRows([
      ["IP address:", ipInput.el],
      ["Subnet mask:", subnetMaskInput.el],
    ]);
    ipAligned.classList.add("sn-indented");
    ipGroup.appendChild(ipAligned);

    generalPanel.appendChild(ipGroup);

    // Group: DNS server addresses
    const dnsGroup = makeGroupBox("DNS server addresses");

    const dnsRadioDisabled = makeRadioRow("Obtain DNS server address automatically", true, false);
    const dnsRadioFixed = makeRadioRow("Use the following DNS server addresses:", true, true);
    dnsGroup.append(dnsRadioDisabled, dnsRadioFixed);

    preferredDnsInput = makeIpInput("0.0.0.0");
    alternateDnsInput = makeIpInput("0.0.0.0");

    const dnsAligned = makeAlignedRows([
      ["Preferred DNS server:", preferredDnsInput.el],
      ["Alternate DNS server:", alternateDnsInput.el],
    ]);
    dnsAligned.classList.add("sn-indented");
    dnsGroup.appendChild(dnsAligned);

    generalPanel.appendChild(dnsGroup);

    // ── DHCP tab panel ────────────────────────────────────────────────
    const dhcpPanel = document.createElement("div");
    dhcpPanel.className = "sn-tab-panel";
    dhcpPanel.dataset.tab = "dhcp";
    dhcpPanel.hidden = true;

    // Group: DHCP server
    const dhcpGroup = makeGroupBox("DHCP server");
    dhcpStartInput = makeIpInput("0.0.0.0");
    dhcpEndInput = makeIpInput("0.0.0.0");
    dhcpGroup.appendChild(
      makeAlignedRows([
        ["Start address:", dhcpStartInput.el],
        ["End address:", dhcpEndInput.el],
      ]),
    );
    dhcpPanel.appendChild(dhcpGroup);

    // Group: DNS records
    const dnsRecGroup = makeGroupBox("DNS records");
    const dnsRecordsArea = document.createElement("textarea");
    dnsRecordsArea.className = "sn-textarea";
    dnsRecordsArea.rows = 3;
    dnsRecordsArea.spellcheck = false;
    dnsRecordsArea.placeholder = "gateway.cb=10.0.2.1";
    els.dnsRecordsArea = dnsRecordsArea;
    dnsRecGroup.appendChild(dnsRecordsArea);
    dhcpPanel.appendChild(dnsRecGroup);

    // Group: Status
    const statusGroup = makeGroupBox("Status");
    const portsList = document.createElement("div");
    portsList.className = "sn-ports-list";
    els.portsList = portsList;
    statusGroup.appendChild(portsList);

    const leasesTitle = document.createElement("div");
    leasesTitle.className = "sn-leases-title";
    leasesTitle.textContent = "DHCP Leases";
    statusGroup.appendChild(leasesTitle);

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
    statusGroup.appendChild(leasesTable);

    dhcpPanel.appendChild(statusGroup);

    // ── Panels collection ─────────────────────────────────────────────
    els.panels = [generalPanel, dhcpPanel];
    root.append(generalPanel, dhcpPanel);

    // ── Button row ────────────────────────────────────────────────────
    const btnRow = document.createElement("div");
    btnRow.className = "sn-btn-row";

    const validationMsg = document.createElement("span");
    validationMsg.className = "sn-validation-msg";
    validationMsg.hidden = true;
    els.validationMsg = validationMsg;

    const saveStatus = document.createElement("span");
    saveStatus.className = "sn-save-status";
    saveStatus.hidden = true;
    els.saveStatus = saveStatus;

    const advancedBtn = document.createElement("button");
    advancedBtn.className = "sn-btn";
    advancedBtn.textContent = "Advanced…";
    els.advancedBtn = advancedBtn;

    const okBtn = document.createElement("button");
    okBtn.className = "sn-btn sn-btn-ok";
    okBtn.textContent = "OK";
    els.okBtn = okBtn;

    const cancelBtn = document.createElement("button");
    cancelBtn.className = "sn-btn";
    cancelBtn.textContent = "Cancel";
    els.cancelBtn = cancelBtn;

    btnRow.append(validationMsg, saveStatus, advancedBtn, okBtn, cancelBtn);
    root.appendChild(btnRow);

    // ── Status bar ────────────────────────────────────────────────────
    const statusBar = document.createElement("cb-statusbar");
    statusBar.className = "sn-statusbar";
    const statusBarText = document.createElement("span");
    els.statusBarText = statusBarText;
    statusBar.appendChild(statusBarText);
    root.appendChild(statusBar);

    return root;
  }

  // ── DOM helpers ───────────────────────────────────────────────────────

  /**
   * Create an XP-style group box (fieldset + legend).
   * @param {string} caption
   */
  function makeGroupBox(caption) {
    const fs = document.createElement("fieldset");
    fs.className = "sn-group";
    const legend = document.createElement("legend");
    legend.className = "sn-group-legend";
    legend.textContent = caption;
    fs.appendChild(legend);
    return fs;
  }

  /**
   * Create a radio row (always visually checked or unchecked; functionally disabled).
   * @param {string} label
   * @param {boolean} disabled
   * @param {boolean} checked
   */
  function makeRadioRow(label, disabled, checked) {
    const row = document.createElement("label");
    row.className = "sn-radio-row" + (disabled && !checked ? " sn-radio-dimmed" : "");
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.disabled = disabled;
    radio.checked = checked;
    const span = document.createElement("span");
    span.textContent = label;
    row.append(radio, span);
    return row;
  }

  /**
   * Create a two-column aligned-rows grid.
   * @param {Array<[string, HTMLElement]>} rows
   */
  function makeAlignedRows(rows) {
    const grid = document.createElement("div");
    grid.className = "sn-aligned-rows";
    for (const [labelText, inputEl] of rows) {
      const labelEl = document.createElement("span");
      labelEl.className = "sn-aligned-label";
      labelEl.textContent = labelText;
      const row = document.createElement("div");
      row.className = "sn-aligned-row";
      row.append(labelEl, inputEl);
      grid.appendChild(row);
    }
    return grid;
  }

  // ── Data helpers ──────────────────────────────────────────────────────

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
    const prefix = maskToPrefix(subnetMaskInput.getValue());
    return {
      gatewayCidr: `${ipInput.getValue()}/${prefix}`,
      dhcpStart: dhcpStartInput.getValue(),
      dhcpEnd: dhcpEndInput.getValue(),
      dnsServers: [preferredDnsInput.getValue(), alternateDnsInput.getValue()]
        .map((s) => s.trim())
        .filter((s) => s && s !== "0.0.0.0"),
      dnsRecords: parseDnsRecords(),
    };
  }

  // ── Render helpers ────────────────────────────────────────────────────

  async function refresh() {
    const cfg = getConfig();
    let cidrIp = "0.0.0.0";
    let cidrMask = "0.0.0.0";
    try {
      const parsed = parseCidr(cfg.gatewayCidr);
      cidrIp = parsed.ip;
      cidrMask = parsed.netmask;
    } catch {
      // leave defaults
    }
    ipInput.setValue(cidrIp);
    subnetMaskInput.setValue(cidrMask);

    const dns = cfg.dnsServers || [];
    preferredDnsInput.setValue(dns[0] || "0.0.0.0");
    alternateDnsInput.setValue(dns[1] || "");

    dhcpStartInput.setValue(cfg.dhcpStart || "0.0.0.0");
    dhcpEndInput.setValue(cfg.dhcpEnd || "0.0.0.0");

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
        icon.className = "px-icon px-server";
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
      els.enableToggle.checked = !next;
      showValidationError(err instanceof Error ? err.message : String(err));
    }
  }

  async function onOk() {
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

  function onCancel() {
    clearValidation();
    clearSaveStatus();
    refresh();
  }

  function onAdvanced() {
    // Switch to DHCP tab
    els.tabsEl.value = "dhcp";
    for (const panel of els.panels) {
      panel.hidden = panel.dataset.tab !== "dhcp";
    }
  }

  return { show, hide, isVisible, onQuit };
}
