// settings-network view — virtual-network control panel on the sdk/gui
// toolkit (DOM-free). XP-style "Internet Protocol (TCP/IP) Properties"
// layout: General (IP address + DNS group boxes), LAN (DHCP server range +
// RAs + DNS records), Services (host TCP/IP listeners) and Internet
// (Wisp uplink) tabs, enable checkbox, OK / Cancel / Apply row, and a live
// status bar driven by the vnet bus topic.

import { signal, computed } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  Box,
  Widget,
  Table,
  FormRow,
  Button,
  Checkbox,
  TabbedPane,
  Input,
  TextArea,
  Icon,
  StatusBar,
  Notice,
  Select,
  DataTable,
  Link,
  each,
  accentColor as accent,
  foregroundColor as fg,
  successColor as success,
  warningColor as warn,
  inputColor as bgInput,
  transparentColor as transparent,
  Style,
  Text,
  Badge,
  Frame,
} from "../../sdk/gui/toolkit.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";
import { mountView, onCleanup, type ViewCx } from "../../sdk/gui/view.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { confirmMacWritesStop } from "../../sdk/system/appletalk.ts";
import { confirmSmbWritesStop } from "../../sdk/system/smb.ts";
import { on } from "../../sdk/system/bus.ts";
import { TOPIC_VNET_STATE } from "../../sdk/system/vnet.ts";
import { GATEWAY_CIDR6_AUTO } from "../../sdk/system/vnet/config.ts";
import {
  loadFields,
  saveFields,
  setEnabled,
  isEnabled,
  getStatus,
  loadWan,
  saveWan,
  WAN_PROVIDERS,
  getProvider,
  udpCapability,
  buildServiceRows,
  loadTailscale,
  connectTailscale,
  loginTailscaleWithAuthKey,
  disconnectTailscale,
  logoutTailscale,
  defaultTailscaleStatus,
  tailscaleStatusSummary,
  buildTailscalePeerRows,
  type NetFormFields,
  type ServiceRow,
  type TailscalePeerRow,
  type TailscaleStatus,
} from "./store.ts";
import { itemAt } from "../../sdk/std/array.ts";

// vnet is an inferred-typed .js module — widen its shapes once at the boundary.
interface VnetPort {
  id: string;
  mac: string;
  attached?: boolean;
  waiting?: boolean;
}
interface VnetLease {
  ip: string;
  mac: string;
  hostname?: string | null;
}
interface VnetService {
  port: number;
  label: string;
  listening: boolean;
}
interface VnetWanStatus {
  up: boolean;
  endpoint: string;
  label: string;
  connected: boolean;
  phase: "idle" | "dialing" | "ready" | "waiting";
  dialFailed: boolean;
  tcpFlows: number;
  udpFlows: number;
}
/** One yore6 port binding from getStatus().yore6 (thunk omitted). */
interface VnetYore6Binding {
  owner: string;
  identity: string;
  port: number;
  protocol: string;
  dnsZone?: string;
}
interface VnetYore6Status {
  enabled: boolean;
  bindings: VnetYore6Binding[];
  activeConnections: number;
}
interface VnetStatus {
  enabled: boolean;
  gateway: string;
  /** Bridge ULA (fdcb:0:0:2::<last-octet>), null when offline. */
  gateway6?: string | null;
  /** LAN ULA prefix advertised via RA, e.g. fdcb:0:0:2::/64. */
  prefix6?: string | null;
  /** wan0 TUN ULA (`<prefix>::2`). */
  wan6?: string | null;
  /** This pc's yore6 identity /128, null before identity loads. */
  identityAddress?: string | null;
  ports: VnetPort[];
  leases: VnetLease[];
  services: VnetService[];
  wan?: VnetWanStatus | null;
  wanError?: string | null;
  tailscale?: TailscaleStatus | null;
  /** Manifest-driven YoreNet proxy (yore6 sink). */
  yore6?: VnetYore6Status | null;
}
const readStatus = (): VnetStatus => getStatus() as VnetStatus;

// A four-octet IP input: the container span is the visual text box; the four
// bare inputs are chromeless cells. "." or a third digit advances the caret.
class IpInput {
  readonly root: Widget;
  private octets: Input[];

  constructor(initial: string, compact = false) {
    this.root = new Text()
      .style("inline")
      .flexRow()
      .minW(0)
      .border(accent(0.4))
      .background(bgInput())
      .padY(compact ? 4 : 2)
      .padX(4)
      .focusWithin(new Style().focusRing());
    this.octets = [0, 1, 2, 3].map((i) => {
      const inp = new Input({ bare: true })
        .size(16)
        .foreground(fg(0.95))
        .background(transparent())
        .noBorder()
        .focusStyle(new Style().focusRing("none"))
        .textAlign("center")
        .padY(1)
        .padX(0)
        .maxLen(3)
        .inputMode("numeric")
        .ariaLabel(`octet ${String(i + 1)}`)
        .onKeys((event) => {
          if (event.kind === "down" && event.key === ".") {
            this.octets[i + 1]?.focus();
            event.consume();
            return;
          }
        })
        .onInput((v) => {
          const clean = v.replace(/\D/g, "");
          if (clean !== v) this.octets[i]?.value(clean);
          if (clean.length === 3) this.octets[i + 1]?.focus();
        });
      return compact ? inp.grow().minW(24) : inp.w(30);
    });
    this.octets.forEach((inp, i) => {
      this.root.child(inp);
      if (i < 3) {
        this.root.child(
          new Text()
            .style("inline")
            .size(16)
            .foreground(fg(0.6))
            .padY(0)
            .padX(1)
            .noSelect()
            .text("."),
        );
      }
    });
    this.setValue(initial || "");
  }

  getValue(): string {
    return this.octets.map((o) => o.getValue() || "0").join(".");
  }

  setValue(s: string): void {
    const parts = s.split(".");
    this.octets.forEach((inp, i) => inp.value(itemAt(parts, i) ?? ""));
  }
}

export interface NetworkView {
  refresh(): void;
  dispose(): void;
}

interface Hooks {
  // OK / Cancel close the window; the app instance wires this to its hide().
  requestHide(): void;
}

function networkView(cx: ViewCx, hooks: Hooks): { root: Window } & Omit<NetworkView, "dispose"> {
  const mobile = isMobile();
  const tab = signal("general");
  const vstatus = signal<VnetStatus>(readStatus());
  const validation = signal("");
  const saveStatus = signal("");

  const ipInput = new IpInput("0.0.0.0", mobile);
  const subnetMaskInput = new IpInput("0.0.0.0", mobile);
  const preferredDnsInput = new IpInput("0.0.0.0", mobile);
  const alternateDnsInput = new IpInput("0.0.0.0", mobile);
  const dhcpStartInput = new IpInput("0.0.0.0", mobile);
  const dhcpEndInput = new IpInput("0.0.0.0", mobile);
  // IPv6 is identity-derived (`gatewayCidr6: "auto"`). The boxes show the
  // live LAN address + prefix; Apply keeps storing the sentinel so a displayed
  // literal is never snapshotted as a manual override.
  const ip6Input = new Input()
    .readOnly(true)
    .size(16)
    .foreground(fg(0.85))
    .background(bgInput())
    .border(accent(0.4))
    .padY(2)
    .padX(4)
    .grow()
    .ariaLabel("IPv6 address")
    .bindValue(computed(() => vstatus.get().gateway6 || ""))
    .focusStyle(new Style().focusRing());
  const prefix6Input = new Input()
    .readOnly(true)
    .size(16)
    .foreground(fg(0.85))
    .background(bgInput())
    .border(accent(0.4))
    .padY(2)
    .padX(4)
    .grow()
    .ariaLabel("IPv6 prefix")
    .bindValue(computed(() => vstatus.get().prefix6 || ""))
    .focusStyle(new Style().focusRing());

  // ── helpers ──

  /** XP-style group box (fieldset + legend). */
  function groupBox(caption: string): Widget {
    // A little tighter than the standard group box: 10px in, 8px under.
    return new Frame(caption).frameColor(fg(0.4)).padX(11).padB(9).gap(4);
  }

  /** Checkbox row used for router features (DHCP server, RA). */
  function checkRow(box: Checkbox, label: string): Widget {
    return new Text()
      .style("caption")
      .flexRow()
      .gap(7)
      .cursor("pointer")
      .child(box)
      .child(new Text().style("inline").size(16).text(label));
  }

  /** Two-column aligned-rows grid (stacked vertically on mobile so IP inputs never overflow). */
  function alignedRows(rows: Array<[string, Widget]>, indented = false): Box {
    if (mobile) {
      const grid = new Box().flexCol().gap(8).minW(0);
      if (indented) grid.padL(10).mT(2);
      for (const [labelText, inputW] of rows) {
        grid.child(
          new Box()
            .flexCol()
            .gap(3)
            .minW(0)
            .wFull()
            .child(new Text(labelText).size(14).foreground(fg(0.8)))
            .child(inputW.wFull().minW(0)),
        );
      }
      return grid;
    }
    const grid = new Box().flexCol().gap(3);
    if (indented) grid.padL(14).mT(2);
    for (const [labelText, inputW] of rows) {
      // Grid's implicit column-stretch (the classic layout) has no flexbox
      // equivalent by default — grow() reproduces it explicitly.
      const row = new FormRow(labelText, inputW.grow().minW(0), { labelWidth: 180, gap: 6 });
      row.labelWidget.size(16).foreground(fg(0.8)).nowrap();
      grid.child(row);
    }
    return grid;
  }

  // The standard tinted secondary face (Button.tint()).
  function snBtn(label: string, onClick: () => void): Button {
    // tint() defaults to 13px; match the panel body (14) so footer actions
    // aren't a step smaller than the form they confirm.
    return new Button().text(label).tint().size(16).nowrap().onClick(onClick);
  }

  // ── widget ↔ form-field marshaling ──
  // The config shaping / validation / persistence all live in store.ts; these
  // two helpers are the only widget-aware seam, moving plain strings across.

  /** Read the panel's widgets into plain form-field strings. */
  function collectFields(): NetFormFields {
    return {
      ip: ipInput.getValue(),
      mask: subnetMaskInput.getValue(),
      // IPv6 is always identity-derived; the boxes are live read-outs.
      ip6: GATEWAY_CIDR6_AUTO,
      prefix6: "64",
      preferredDns: preferredDnsInput.getValue(),
      alternateDns: alternateDnsInput.getValue(),
      dhcpStart: dhcpStartInput.getValue(),
      dhcpEnd: dhcpEndInput.getValue(),
      dnsRecordsText: dnsRecordsArea.getValue(),
      dhcpServerEnabled: dhcpServerCheck.isChecked(),
      routerAdvertisementsEnabled: raCheck.isChecked(),
    };
  }

  /** Write plain form-field strings back into the panel's widgets. */
  function applyFields(f: NetFormFields): void {
    ipInput.setValue(f.ip);
    subnetMaskInput.setValue(f.mask);
    preferredDnsInput.setValue(f.preferredDns);
    alternateDnsInput.setValue(f.alternateDns);
    dhcpStartInput.setValue(f.dhcpStart);
    dhcpEndInput.setValue(f.dhcpEnd);
    dnsRecordsArea.value(f.dnsRecordsText);
    dhcpServerCheck.checked(f.dhcpServerEnabled);
    raCheck.checked(f.routerAdvertisementsEnabled);
  }

  function refresh(): void {
    applyFields(loadFields());
    enableCheck.checked(isEnabled());
    const wp = loadWan();
    wanEnabled.set(wp.enabled);
    wanProvider.set(wp.provider);
    wanToken.set(wp.credentials?.password ?? "");
    wanCustomUrl.set(wp.custom?.url ?? "");
    wanCustomVersion.set(String(wp.custom?.wispVersion ?? 1));
    wanCheck.checked(wp.enabled);
    providerSelect.value(wp.provider);
    tokenInput.value(wp.credentials?.password ?? "");
    customUrlInput.value(wp.custom?.url ?? "");
    customVersionSelect.value(String(wp.custom?.wispVersion ?? 1));
    wanError.set("");
    validation.set("");
    saveStatus.set("");
    renderStatus();
    refreshServiceRows();
  }

  function renderStatus(): void {
    const status = readStatus();
    vstatus.set(status);
    enableCheck.checked(status.enabled);
  }

  // ── event handlers ──

  async function onToggleEnabled(next: boolean): Promise<void> {
    // The network off ends every Mac's AppleShare session: ask first if a
    // Mac is copying a file to this computer.
    if (
      !next &&
      (!(await confirmMacWritesStop("Turn Network Off")) ||
        !(await confirmSmbWritesStop("Turn Network Off")))
    ) {
      enableCheck.checked(true);
      return;
    }
    const err = await setEnabled(next);
    if (err) {
      enableCheck.checked(!next);
      validation.set(err);
    }
  }

  /** Validate + save the form. Returns true on success. */
  async function applyConfig(): Promise<boolean> {
    validation.set("");
    saveStatus.set("");
    const err = await saveFields(collectFields());
    if (err) {
      validation.set(err);
      return false;
    }
    saveStatus.set("Saved.");
    return true;
  }

  // ── General tab ──

  const enableCheck = new Checkbox().m(0).onChange((on) => void onToggleEnabled(on));
  const raCheck = new Checkbox().m(0);
  const dhcpServerCheck = new Checkbox().m(0);

  const generalPanel = new Box()
    .flexCol()
    .gap(8)
    .grow()
    .scrollY()
    .padT(8)
    .padX(12)
    .padB(0)
    .child(
      new Text()
        .style("caption")
        .flexRow()
        .gap(7)
        .cursor("pointer")
        .child(enableCheck)
        .child(new Text().style("inline").text("Enable virtual network")),
    )
    .child(
      groupBox("IP address").child(
        alignedRows([
          ["IP address:", ipInput.root],
          ["Subnet mask:", subnetMaskInput.root],
        ]),
      ),
    )
    .child(
      groupBox("IPv6 address").child(
        alignedRows([
          ["IP address:", ip6Input],
          ["Prefix:", prefix6Input],
        ]),
      ),
    )
    .child(
      groupBox("DNS server addresses").child(
        alignedRows([
          ["Preferred DNS server:", preferredDnsInput.root],
          ["Alternate DNS server:", alternateDnsInput.root],
        ]),
      ),
    );

  // ── LAN tab (guest addressing: DHCPv4 + IPv6 RAs) ──

  const dnsRecordsArea = new TextArea()
    .rows(3)
    .spellcheck(false)
    .placeholder("gateway.internal=10.0.2.1")
    .size(16)
    .foreground(fg(0.95))
    .background(accent(0.06))
    .border(accent(0.3))
    .padY(4)
    .padX(7)
    .resize("vertical")
    .minH(52)
    .focusStyle(new Style().background(accent(0.1)).focusRing());

  const PORTS_EMPTY: VnetPort = { id: "\0empty", mac: "" };
  const portsList = each(
    computed(() => {
      const s = vstatus.get();
      return s.ports.length ? s.ports : [PORTS_EMPTY];
    }),
    (p) =>
      p === PORTS_EMPTY
        ? new Text()
            .style("inline")
            .size(16)
            .opacity(0.55)
            .italic()
            .bindText(
              computed(() => (vstatus.get().enabled ? "No ports attached." : "Network offline.")),
            )
        : new Box()
            .flexRow()
            .gap(5)
            .size(16)
            .padY(1)
            .padX(3)
            .child(new Icon("server").w(14).h(14).opacity(0.7))
            .child(new Text().style("inline").text(`${p.id}  ${p.mac}`))
            // Slot state (#434): a port past the 8-slot tap pool waits and
            // auto-attaches when a slot frees — surface that instead of the
            // old silent no-network.
            .child(
              new Text()
                .style("inline")
                .size(14)
                .italic()
                .opacity(0.65)
                .text(p.waiting ? "— waiting for a network slot" : ""),
            ),
  )
    .flexCol()
    .gap(2)
    .minH(16);

  // One row per listener, with its address on both TCP/IP families.
  const serviceRows = signal<ServiceRow[]>([]);

  /** Rebuild the rows from the live listener and interface status. */
  function refreshServiceRows(): void {
    const s = vstatus.get();
    serviceRows.set(
      buildServiceRows({
        gateway: s.gateway,
        gateway6: s.gateway6,
        services: s.services,
      }),
    );
  }

  const servicesTable = new DataTable()
    .columns(
      mobile
        ? [
            { id: "status", header: "", width: 20, resizable: false },
            { id: "label", header: "Service", width: 105 },
            { id: "ipv4", header: "IPv4", width: 110 },
            { id: "ipv6", header: "IPv6", width: 145 },
            { id: "copy", header: "", width: 54, sortable: false, resizable: false },
          ]
        : [
            { id: "status", header: "", width: 24, resizable: false },
            { id: "label", header: "Service", width: 150 },
            { id: "ipv4", header: "IPv4", width: 145 },
            { id: "ipv6", header: "IPv6", width: 250 },
            { id: "copy", header: "", width: 60, sortable: false, resizable: false },
          ],
    )
    .bindData(
      computed(() =>
        serviceRows.get().map((r) => {
          const btn = new Button().text("Copy").tint().size(13).padY(1).padX(5).nowrap();
          btn.onClick(() => {
            onCopyText(r.ipv6 || r.ipv4, btn, "Copy");
          });
          return {
            id: `${String(r.id)}:${r.label}`,
            cells: [
              new Badge().dot(8).background(r.listening ? success(1) : fg(0.3)),
              r.label,
              r.ipv4,
              r.ipv6,
              btn,
            ],
            sortKeys: [r.listening ? "listening" : "not listening", r.label, r.ipv4, r.ipv6, ""],
          };
        }),
      ),
    )
    .persist("yore.settings-network.services-tcpip")
    .border(accent(0.4));

  /** Copy `text`, flashing the button that triggered it back to `restore`. */
  function onCopyText(text: string, btn: Button, restore: string): void {
    if (!text) return;
    btn.writeClipboard(text);
    btn.text("Copied!").enabled(false);
    const timer = setTimeout(() => {
      btn.text(restore).enabled(true);
    }, 1200);
    btn.own(() => {
      clearTimeout(timer);
    });
  }

  const LEASES_EMPTY: VnetLease = { ip: "\0empty", mac: "" };
  const leasesTable = new Table().wFull().size(16);
  const leasesHead = leasesTable.head().row();
  for (const col of ["IP", "MAC", "Hostname"])
    leasesHead
      .headerCell(col)
      .align("left")
      .size(14)
      .opacity(0.6)
      .weight("normal")
      .borderBottom(accent(0.2))
      .padT(1)
      .padR(5)
      .padB(2)
      .padL(0);
  const leasesBody = leasesTable.body();
  each(
    computed(() => {
      const s = vstatus.get();
      return s.leases.length ? s.leases : [LEASES_EMPTY];
    }),
    (lease) => {
      const tr = leasesBody.row();
      if (lease === LEASES_EMPTY) {
        // The classic .sn-leases-empty padding (6px 0) was dead — the
        // .sn-leases-table td rule (0-1-1) outranked it — so the real row
        // renders with the normal td padding, color, and bottom border.
        tr.cell("No leases.")
          .columnSpan(3)
          .opacity(0.5)
          .italic()
          .align("center")
          .padT(2)
          .padR(5)
          .padB(2)
          .padL(0)
          .foreground(fg(0.9))
          .borderBottom(accent(0.08));
        return tr;
      }
      for (const val of [lease.ip, lease.mac, lease.hostname ?? "—"])
        tr.cell(val).padT(2).padR(5).padB(2).padL(0).foreground(fg(0.9)).borderBottom(accent(0.08));
      return tr;
    },
    leasesBody,
  );

  const lanPanel = new Box()
    .flexCol()
    .gap(8)
    .grow()
    .scrollY()
    .padT(8)
    .padX(12)
    .padB(0)
    .child(
      groupBox("DHCP server")
        .child(checkRow(dhcpServerCheck, "Enable DHCP Server"))
        .child(
          alignedRows([
            ["Start address:", dhcpStartInput.root],
            ["End address:", dhcpEndInput.root],
          ]),
        )
        .child(new Text().size(14).opacity(0.6).mT(4).text("Leases"))
        .child(leasesTable),
    )
    .child(
      groupBox("Router Advertisements").child(checkRow(raCheck, "Enable Router Advertisements")),
    )
    .child(groupBox("DNS records").child(dnsRecordsArea))
    // Attached guest NICs — who's on the LAN, which is this tab's subject.
    // (It used to hang off the Host services box, where it was a stray.)
    .child(groupBox("Attached ports").child(portsList));

  // ── Services tab (TCP/IP listeners on this desktop) ──

  const yorenetPanel = new Box().flexCol().grow().padT(8).padX(12).padB(8).child(servicesTable);

  // ── Internet tab (wan0 Wisp uplink) ──

  const wanInit = loadWan();
  const wanEnabled = signal(wanInit.enabled);
  const wanProvider = signal(wanInit.provider);
  const wanToken = signal(wanInit.credentials?.password ?? "");
  const wanCustomUrl = signal(wanInit.custom?.url ?? "");
  const wanCustomVersion = signal(String(wanInit.custom?.wispVersion ?? 1));
  const wanError = signal("");

  const selectedProvider = computed(() => getProvider(wanProvider.get()));
  const providerNote = computed(() => selectedProvider.get()?.note ?? "");
  const needsToken = computed(() => !!selectedProvider.get()?.requiresAuth);
  const needsEndpoint = computed(() => !!selectedProvider.get()?.needsEndpoint);
  const udpCap = computed(() => {
    const p = selectedProvider.get();
    return p ? udpCapability(p) : { ok: true, text: "" };
  });

  const wanCheck = new Checkbox()
    .m(0)
    .checked(wanInit.enabled)
    .onChange((on) => void onToggleWan(on));
  const providerSelect = new Select(WAN_PROVIDERS.map((p) => ({ value: p.id, label: p.label })))
    .value(wanInit.provider)
    .onChange((id) => void onSelectProvider(id));
  const tokenInput = new Input()
    .password()
    .placeholder("Paste your API token")
    .value(wanInit.credentials?.password ?? "")
    .onInput((v) => {
      wanToken.set(v);
    })
    .onBlur(() => void onEditToken());
  // Your own Wisp gateway (#799). Persisted on blur like the token field, so
  // the uplink isn't cycled on every keystroke of a half-typed URL.
  const customUrlInput = new Input()
    .placeholder("wss://relay.example.com/")
    .value(wanInit.custom?.url ?? "")
    .onInput((v) => {
      wanCustomUrl.set(v);
    })
    .onBlur(() => void onEditCustom());
  const customVersionSelect = new Select([
    { value: "1", label: "Wisp v1" },
    { value: "2", label: "Wisp v2" },
  ])
    .value(String(wanInit.custom?.wispVersion ?? 1))
    .onChange((v) => {
      wanCustomVersion.set(v);
      void onEditCustom();
    });

  const wanStatusText = computed(() => {
    const s = vstatus.get();
    const w = s.wan;
    if (!isEnabled()) return "The virtual network is off.";
    if (s.wanError) return s.wanError;
    if (!w || !w.up) return "Off";
    const flows = w.tcpFlows + w.udpFlows;
    if (w.connected) return `Connected — ${String(flows)} active flow${flows !== 1 ? "s" : ""}.`;
    if (w.phase === "dialing") return "Connecting to the gateway…";
    if (w.dialFailed) {
      return w.phase === "waiting"
        ? "Couldn't reach the gateway. Trying again…"
        : "Couldn't reach the gateway.";
    }
    return "Ready";
  });
  const wanDotColor = computed(() => {
    const s = vstatus.get();
    if (s.wanError) return accent(0.9);
    const w = s.wan;
    if (w?.connected) return success(1);
    if (w?.dialFailed) return accent(0.9);
    return w?.up ? accent(0.6) : fg(0.3);
  });

  async function persistWan(): Promise<void> {
    wanError.set("");
    const token = wanToken.get().trim();
    const customUrl = wanCustomUrl.get().trim();
    const err = await saveWan({
      enabled: wanEnabled.get(),
      provider: wanProvider.get(),
      credentials: needsToken.get() && token ? { username: "", password: token } : undefined,
      // Kept even while another provider is selected — switching away and back
      // shouldn't make the user retype their relay.
      custom: customUrl
        ? { url: customUrl, wispVersion: wanCustomVersion.get() === "2" ? 2 : 1 }
        : undefined,
    });
    if (err) wanError.set(err);
    renderStatus();
  }
  async function onToggleWan(on: boolean): Promise<void> {
    wanEnabled.set(on);
    await persistWan();
  }
  async function onSelectProvider(id: string): Promise<void> {
    wanProvider.set(id);
    // Turning on an auth provider with no token yet is inert (resolve fails
    // cleanly); persist so the choice sticks and any error surfaces.
    if (wanEnabled.get()) await persistWan();
  }
  async function onEditToken(): Promise<void> {
    if (wanEnabled.get() && needsToken.get()) await persistWan();
  }
  async function onEditCustom(): Promise<void> {
    // Persist unconditionally so the URL survives even while the uplink is off
    // or another provider is selected; only a live custom uplink re-cycles.
    await persistWan();
  }

  const internetPanel = new Box()
    .flexCol()
    .gap(8)
    .grow()
    .scrollY()
    .padT(8)
    .padX(12)
    .padB(0)
    .child(
      new Text()
        .style("caption")
        .flexRow()
        .gap(7)
        .cursor("pointer")
        .child(wanCheck)
        .child(new Text().style("inline").text("Let machines reach the Internet")),
    )
    .child(
      groupBox("Gateway")
        .child(alignedRows([["Provider:", providerSelect]]))
        .child(
          // UDP capability — a TCP-only relay silently drops guest UDP, so this
          // is the only place the user learns QUIC/UDP apps won't work.
          new Box()
            .flexRow()
            .gap(6)
            .items("center")
            .mT(2)
            .child(
              new Badge()
                .dot(8)
                .bindLight(computed(() => (udpCap.get().ok ? success(1) : warn(1)))),
            )
            .child(
              new Text()
                .style("inline")
                .size(14)
                .foreground(fg(0.7))
                .bindText(computed(() => udpCap.get().text)),
            ),
        )
        .child(
          // The credential row appears only for a provider that needs a token.
          new Box()
            .flexCol()
            .bindVisible(needsToken)
            .child(alignedRows([["Token:", tokenInput]])),
        )
        .child(
          // …and the endpoint rows only for a provider whose relay you name
          // yourself (the `custom` one).
          new Box()
            .flexCol()
            .bindVisible(needsEndpoint)
            .child(
              alignedRows([
                ["Relay URL:", customUrlInput],
                ["Protocol:", customVersionSelect],
              ]),
            ),
        )
        .child(
          new Text()
            .style("inline")
            .size(14)
            .foreground(fg(0.6))
            .mT(2)
            .bindText(providerNote)
            .bindVisible(computed(() => !!providerNote.get())),
        )
        .child(
          new Notice("info")
            .size(14)
            .padY(4)
            .padX(8)
            .mT(2)
            .text("The gateway can see which sites your machines visit."),
        ),
    )
    .child(
      groupBox("Status")
        .child(
          new Box()
            .flexRow()
            .gap(7)
            .items("center")
            .child(new Badge().dot(9).bindLight(wanDotColor))
            .child(
              new Text().style("inline").size(16).foreground(fg(0.85)).bindText(wanStatusText),
            ),
        )
        .child(
          new Text()
            .style("inline")
            .size(14)
            .foreground(accent(0.9))
            .mT(2)
            .bindText(wanError)
            .bindVisible(computed(() => !!wanError.get())),
        ),
    );

  // ── Tailscale tab (tailscale0 L3 TUN) ──

  const tsInit = loadTailscale();
  const tsHostname = signal(tsInit.hostname);
  const tsAuthKey = signal("");
  const tsActionError = signal("");

  const tsStatus = computed<TailscaleStatus>(
    () => vstatus.get().tailscale ?? defaultTailscaleStatus(tsInit),
  );
  const tsEnabled = computed(() => tsStatus.get().enabled);
  const tsSummary = computed(() => tailscaleStatusSummary(tsStatus.get(), vstatus.get().enabled));
  const tsDotColor = computed(() => {
    const tone = tsSummary.get().tone;
    if (tone === "ok") return success(1);
    if (tone === "warn") return accent(0.9);
    if (tone === "busy") return accent(0.6);
    return fg(0.3);
  });
  const tsNeedsLogin = computed(() => {
    const s = tsStatus.get();
    return s.phase === "needs-login" || !!s.authUrl;
  });
  const tsHasIdentity = computed(() => {
    const s = tsStatus.get();
    return !!(s.ipv4 || s.ipv6 || s.dnsName);
  });
  const tsCanSignOut = computed(() => {
    const s = tsStatus.get();
    return s.phase === "running" || s.phase === "needs-login" || s.phase === "starting";
  });
  const tsErrorLine = computed(() => tsActionError.get() || tsStatus.get().error || "");

  const tsCheck = new Checkbox().bindChecked(tsEnabled).onChange((on) => {
    void onToggleTailscale(on);
  });

  const tsHostInput = new Input()
    .placeholder("yore")
    .value(tsInit.hostname)
    .onInput((v) => {
      tsHostname.set(v);
    })
    .onBlur(() => {
      if (tsEnabled.get()) void onReconnectTailscale();
    });

  const tsAuthKeyInput = new Input()
    .type("password")
    .placeholder("tskey-auth-…")
    .onInput((v) => {
      tsAuthKey.set(v);
    });

  async function onToggleTailscale(on: boolean): Promise<void> {
    tsActionError.set("");
    if (on) {
      const err = await connectTailscale({ hostname: tsHostname.get() });
      if (err) tsActionError.set(err);
    } else {
      await disconnectTailscale();
    }
    renderStatus();
  }

  async function onReconnectTailscale(): Promise<void> {
    tsActionError.set("");
    const err = await connectTailscale({ hostname: tsHostname.get() });
    if (err) tsActionError.set(err);
    renderStatus();
  }

  async function onUseAuthKey(): Promise<void> {
    tsActionError.set("");
    const key = tsAuthKey.get().trim();
    if (!key) {
      tsActionError.set("Enter an auth key first.");
      return;
    }
    const err = await loginTailscaleWithAuthKey(key);
    if (err) {
      tsActionError.set(err);
    } else {
      tsAuthKey.set("");
      tsAuthKeyInput.value("");
    }
    renderStatus();
  }

  async function onSignOutTailscale(): Promise<void> {
    tsActionError.set("");
    await logoutTailscale();
    renderStatus();
  }

  const tsCopyLinkBtn = new Button()
    .text("Copy Link")
    .tint()
    .size(14)
    .padY(2)
    .padX(8)
    .onClick(() => {
      const url = tsStatus.get().authUrl;
      if (url) onCopyText(url, tsCopyLinkBtn, "Copy Link");
    });

  const tsIpv4CopyBtn = new Button()
    .text("Copy")
    .tint()
    .size(13)
    .padY(1)
    .padX(6)
    .onClick(() => {
      const ip = tsStatus.get().ipv4;
      if (ip) onCopyText(ip, tsIpv4CopyBtn, "Copy");
    });

  const tsIpv6CopyBtn = new Button()
    .text("Copy")
    .tint()
    .size(13)
    .padY(1)
    .padX(6)
    .onClick(() => {
      const ip = tsStatus.get().ipv6;
      if (ip) onCopyText(ip, tsIpv6CopyBtn, "Copy");
    });

  const tsDnsCopyBtn = new Button()
    .text("Copy")
    .tint()
    .size(13)
    .padY(1)
    .padX(6)
    .onClick(() => {
      const name = tsStatus.get().dnsName;
      if (name) onCopyText(name, tsDnsCopyBtn, "Copy");
    });

  const PEERS_EMPTY: TailscalePeerRow = { id: "\0empty", name: "", ip: "", os: "", online: false };
  const peersTable = new Table().wFull().size(15);
  const peersHead = peersTable.head().row();
  for (const col of ["", "Device", "IP", "OS", ""])
    peersHead
      .headerCell(col)
      .align("left")
      .size(14)
      .opacity(0.6)
      .weight("normal")
      .borderBottom(accent(0.2))
      .padT(1)
      .padR(5)
      .padB(2)
      .padL(0);
  const peersBody = peersTable.body();
  each(
    computed(() => {
      const rows = buildTailscalePeerRows(tsStatus.get().peers);
      return rows.length ? rows : [PEERS_EMPTY];
    }),
    (peer) => {
      const tr = peersBody.row();
      if (peer === PEERS_EMPTY) {
        tr.cell("")
          .columnSpan(5)
          .opacity(0.55)
          .italic()
          .align("center")
          .padT(4)
          .padR(5)
          .padB(4)
          .padL(0)
          .foreground(fg(0.9))
          .child(
            new Text()
              .style("inline")
              .bindText(
                computed(() =>
                  tsStatus.get().phase === "running"
                    ? "No other devices on this tailnet."
                    : "Connect to see devices on your tailnet.",
                ),
              ),
          );
        return tr;
      }
      tr.cell("")
        .padT(2)
        .padR(5)
        .padB(2)
        .padL(0)
        .borderBottom(accent(0.08))
        .child(new Badge().dot(8).background(peer.online ? success(1) : fg(0.3)));
      for (const val of [peer.name, peer.ip, peer.os]) {
        tr.cell(val).padT(2).padR(5).padB(2).padL(0).foreground(fg(0.9)).borderBottom(accent(0.08));
      }
      const copyBtn = new Button().text("Copy").tint().size(13).padY(1).padX(5).nowrap();
      copyBtn.onClick(() => {
        if (peer.ip !== "—") onCopyText(peer.ip, copyBtn, "Copy");
      });
      tr.cell("").padT(2).padR(0).padB(2).padL(0).borderBottom(accent(0.08)).child(copyBtn);
      return tr;
    },
    peersBody,
  );

  const tailscalePanel = new Box()
    .flexCol()
    .gap(8)
    .grow()
    .scrollY()
    .padT(8)
    .padX(12)
    .padB(8)
    .child(
      new Box()
        .flexRow()
        .items("center")
        .justify("between")
        .gap(8)
        .child(
          new Text()
            .style("caption")
            .flexRow()
            .gap(7)
            .cursor("pointer")
            .child(tsCheck)
            .child(new Text().style("inline").text("Connect to Tailscale")),
        )
        .child(snBtn("Sign Out", () => void onSignOutTailscale()).bindVisible(tsCanSignOut)),
    )
    .child(
      groupBox("Connection")
        .child(alignedRows([["Device name:", tsHostInput]]))
        .child(
          new Box()
            .flexRow()
            .gap(7)
            .items("center")
            .mT(4)
            .child(new Badge().dot(9).bindLight(tsDotColor))
            .child(
              new Text()
                .style("inline")
                .size(16)
                .foreground(fg(0.85))
                .bindText(computed(() => tsSummary.get().text)),
            ),
        )
        .child(
          new Text()
            .style("inline")
            .size(14)
            .foreground(accent(0.9))
            .mT(2)
            .bindText(tsErrorLine)
            .bindVisible(computed(() => !!tsErrorLine.get())),
        ),
    )
    .child(
      groupBox("Sign in")
        .bindVisible(tsNeedsLogin)
        .child(
          new Box()
            .flexRow()
            .items("center")
            .gap(8)
            .child(
              bindWidget(() => {
                const url = tsStatus.get().authUrl;
                if (!url) {
                  return new Text()
                    .style("inline")
                    .size(15)
                    .opacity(0.7)
                    .text("Getting sign-in link…");
                }
                return new Link(url, "Sign in to Tailscale", { accented: true });
              }),
            )
            .child(tsCopyLinkBtn.bindVisible(computed(() => !!tsStatus.get().authUrl))),
        )
        .child(
          new Box()
            .flexRow()
            .items("center")
            .gap(6)
            .mT(4)
            .child(new Text().style("inline").size(14).opacity(0.7).text("Auth key:"))
            .child(tsAuthKeyInput.grow())
            .child(snBtn("Use Key", () => void onUseAuthKey())),
        ),
    )
    .child(
      groupBox("This device")
        .bindVisible(tsHasIdentity)
        .child(
          new Box()
            .flexRow()
            .items("center")
            .justify("between")
            .gap(6)
            .bindVisible(computed(() => !!tsStatus.get().ipv4))
            .child(
              new Text()
                .style("inline")
                .size(15)
                .bindText(computed(() => `IPv4: ${tsStatus.get().ipv4 ?? ""}`)),
            )
            .child(tsIpv4CopyBtn),
        )
        .child(
          new Box()
            .flexRow()
            .items("center")
            .justify("between")
            .gap(6)
            .bindVisible(computed(() => !!tsStatus.get().ipv6))
            .child(
              new Text()
                .style("inline")
                .size(15)
                .bindText(computed(() => `IPv6: ${tsStatus.get().ipv6 ?? ""}`)),
            )
            .child(tsIpv6CopyBtn),
        )
        .child(
          new Box()
            .flexRow()
            .items("center")
            .justify("between")
            .gap(6)
            .bindVisible(computed(() => !!tsStatus.get().dnsName))
            .child(
              new Text()
                .style("inline")
                .size(15)
                .bindText(computed(() => `MagicDNS: ${tsStatus.get().dnsName ?? ""}`)),
            )
            .child(tsDnsCopyBtn),
        ),
    )
    .child(groupBox("Devices").child(peersTable));

  // ── button row + status bar ──

  // Under the tab frame, aligned with its edges (a classic property sheet).
  const btnRow = new Box()
    .flexRow()
    .justify("end")
    .gap(6)
    .padB(8)
    .padX(8)
    .flexNone()
    .child(
      // Inline validation banner — Notice bakes the info tone (accent border-
      // left + tint); size/padding/grow stay per-caller layout overrides.
      new Notice("info")
        .foreground(accent(1))
        .size(14)
        .padY(2)
        .padX(6)
        .grow()
        .mR(4)
        .bindText(validation)
        .bindVisible(computed(() => !!validation.get())),
    )
    .child(
      new Text()
        .style("inline")
        .size(14)
        .opacity(0.75)
        .foreground(accent(0.9))
        .grow()
        .mR(4)
        .bindText(saveStatus)
        .bindVisible(computed(() => !!saveStatus.get())),
    )
    .child(
      snBtn("OK", () => {
        void applyConfig().then((ok) => {
          if (ok) hooks.requestHide();
        });
      }),
    )
    .child(
      snBtn("Cancel", () => {
        validation.set("");
        saveStatus.set("");
        refresh();
        hooks.requestHide();
      }),
    )
    .child(snBtn("Apply", () => void applyConfig()));

  const statusBarText = computed(() => {
    const s = vstatus.get();
    if (!s.enabled) return "Virtual network disabled";
    const portCount = s.ports.length;
    const leaseCount = s.leases.length;
    const waitingCount = s.ports.filter((p) => p.waiting).length;
    const waitingNote = waitingCount ? `, ${String(waitingCount)} waiting for a slot` : "";
    const v6 = s.gateway6 ? ` · ${s.gateway6}` : "";
    return `Gateway ${s.gateway}${v6} — ${String(portCount)} port${portCount !== 1 ? "s" : ""}, ${String(leaseCount)} lease${leaseCount !== 1 ? "s" : ""}${waitingNote}`;
  });

  const root = cx.window;
  root.title("TCP/IP").fill().clip().size(16).foreground(fg(0.9));
  const tabs = new TabbedPane(
    [
      { value: "general", label: "General" },
      { value: "lan", label: "LAN" },
      { value: "yorenet", label: "Services" },
      { value: "internet", label: "Internet" },
      { value: "tailscale", label: "Tailscale" },
    ],
    { variant: "connected" },
  )
    .bindValue(tab)
    .onChange((value) => {
      tab.set(value);
    })
    .pane("general", generalPanel)
    .pane("lan", lanPanel)
    .pane("yorenet", yorenetPanel)
    .pane("internet", internetPanel)
    .pane("tailscale", tailscalePanel);
  root
    // Inset from the window edge, so the tab frame does not double the
    // window's own border.
    .child(new Box().flexCol().grow().minH(0).p(8).child(tabs))
    .child(btnRow)
    .child(
      new StatusBar().flexNone().wFull().child(new Text().style("inline").bindText(statusBarText)),
    );

  onCleanup(
    on(TOPIC_VNET_STATE, () => {
      renderStatus();
      refreshServiceRows();
    }),
  );
  refresh();

  return { root, refresh };
}

export function buildNetworkView(window: Window, hooks: Hooks): NetworkView {
  const {
    handle: { refresh },
    dispose,
  } = mountView(window, (cx) => networkView(cx, hooks));
  return { refresh, dispose };
}
