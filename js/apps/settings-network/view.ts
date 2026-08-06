// settings-network view — virtual-network control panel on the sdk/gui
// toolkit (DOM-free). XP-style "Internet Protocol (TCP/IP) Properties"
// layout: General (IP address + DNS group boxes), LAN (DHCP server range +
// RAs + DNS records), YoreNet (host services + proxy URLs) and Internet
// (Wisp uplink) tabs, enable checkbox, OK / Cancel / Apply row, and a live
// status bar driven by the vnet bus topic.

import {
  Window,
  Box,
  Label,
  Widget,
  Span,
  FieldLabel,
  Fieldset,
  Legend,
  Table,
  TableHead,
  TableBody,
  TableRow,
  TableHeaderCell,
  TableCell,
  FormRow,
  Button,
  Checkbox,
  Tabs,
  Input,
  TextArea,
  Icon,
  StatusBar,
  Notice,
  Select,
  Dot,
  DataTable,
  each,
  signal,
  computed,
  accent,
  fg,
  success,
  warn,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../../sdk/gui/view.ts";
import { on } from "../../bus.ts";
import { TOPIC_VNET_STATE } from "../../vnet/index.ts";
import { IDENTITY_BUZZ, IDENTITY_NET_FS } from "../../vnet/yore6-addr.ts";
import { getIdentity } from "../../net-fs/identity.ts";
import { loadOrCreate } from "../../identity.ts";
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
  type NetFormFields,
  type ServiceRow,
} from "./store.ts";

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
  connected: boolean;
  tcpFlows: number;
  udpFlows: number;
}
/** One yore6 port binding from getStatus().yore6 (thunk omitted). */
interface VnetYore6Binding {
  appId: string;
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
  /** True when IPv6 addressing is identity-derived ("auto"), not manual. */
  gateway6Auto?: boolean;
  /** This pc's yore6 identity /128, null before identity loads. */
  identityAddress?: string | null;
  ports: VnetPort[];
  leases: VnetLease[];
  services: VnetService[];
  wan?: VnetWanStatus | null;
  wanError?: string | null;
  /** Manifest-driven YoreNet proxy (yore6 sink). */
  yore6?: VnetYore6Status | null;
}
const readStatus = (): VnetStatus => getStatus() as VnetStatus;

// A four-octet IP input: the container span is the visual text box; the four
// bare inputs are chromeless cells. "." or a third digit advances the caret.
class IpInput {
  readonly root: Widget;
  private octets: Input[];

  constructor(initial: string) {
    this.root = new Span()
      .flexRow()
      .border(accent(0.4))
      .bg("var(--bg-input)")
      .padY(2)
      .padX(4)
      .focusWithin((s) => s.outline(`1px solid ${accent(0.6)}`).outlineOffset(-1));
    this.octets = [0, 1, 2, 3].map((i) =>
      new Input({ bare: true })
        .size(16)
        .color(fg(0.95))
        .bg("transparent")
        .borderNone()
        .outline("none")
        .w(30)
        .align("center")
        .padY(1)
        .padX(0)
        .maxLen(3)
        .attr("inputmode", "numeric")
        .attr("aria-label", `octet ${i + 1}`)
        .onKey((key, preventDefault) => {
          if (key === ".") {
            preventDefault();
            this.octets[i + 1]?.focus();
          }
        })
        .onInput((v) => {
          const clean = v.replace(/\D/g, "");
          if (clean !== v) this.octets[i].value(clean);
          if (clean.length === 3) this.octets[i + 1]?.focus();
        }),
    );
    this.octets.forEach((inp, i) => {
      this.root.child(inp);
      if (i < 3) {
        this.root.child(new Span().size(16).color(fg(0.6)).padY(0).padX(1).noSelect().text("."));
      }
    });
    this.setValue(initial || "");
  }

  getValue(): string {
    return this.octets.map((o) => o.getValue() || "0").join(".");
  }

  setValue(s: string): void {
    const parts = String(s).split(".");
    this.octets.forEach((inp, i) => inp.value(parts[i] !== undefined ? parts[i] : ""));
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
  const tab = signal("general");
  const vstatus = signal<VnetStatus>(readStatus());
  const validation = signal("");
  const saveStatus = signal("");

  const ipInput = new IpInput("0.0.0.0");
  const subnetMaskInput = new IpInput("0.0.0.0");
  const preferredDnsInput = new IpInput("0.0.0.0");
  const alternateDnsInput = new IpInput("0.0.0.0");
  const dhcpStartInput = new IpInput("0.0.0.0");
  const dhcpEndInput = new IpInput("0.0.0.0");
  const ip6Input = new Input()
    .placeholder("auto")
    .size(16)
    .color(fg(0.95))
    .bg("var(--bg-input)")
    .border(accent(0.4))
    .padY(2)
    .padX(4)
    .outline("none")
    .grow()
    .focusStyle((s) => s.outline(`1px solid ${accent(0.6)}`).outlineOffset(-1));
  const prefix6Input = new Input()
    .placeholder("64")
    .size(16)
    .color(fg(0.95))
    .bg("var(--bg-input)")
    .border(accent(0.4))
    .padY(2)
    .padX(4)
    .w(48)
    .maxLen(3)
    .attr("inputmode", "numeric")
    .outline("none")
    .focusStyle((s) => s.outline(`1px solid ${accent(0.6)}`).outlineOffset(-1));

  // ── helpers ──

  /** XP-style group box (fieldset + legend). */
  function groupBox(caption: string): Widget {
    return new Fieldset()
      .border(fg(0.4))
      .padT(6)
      .padX(10)
      .padB(8)
      .m(0)
      .flexCol()
      .gap(4)
      .child(new Legend().size(14).color(fg(0.7)).padY(0).padX(4).text(caption));
  }

  /** Checkbox row used for router features (DHCP server, RA). */
  function checkRow(box: Checkbox, label: string): Widget {
    return new FieldLabel()
      .flexRow()
      .gap(7)
      .cursor("pointer")
      .child(box)
      .child(new Span().size(16).text(label));
  }

  /** Two-column aligned-rows grid. */
  function alignedRows(rows: Array<[string, Widget]>, indented = false): Box {
    const grid = new Box().flexCol().gap(3);
    if (indented) grid.padL(14).mT(2);
    for (const [labelText, inputW] of rows) {
      // Grid's implicit column-stretch (the classic layout) has no flexbox
      // equivalent by default — grow() reproduces it explicitly.
      const row = new FormRow(labelText, inputW.grow(), { labelWidth: 180, gap: 6 });
      row.labelWidget.size(16).color(fg(0.8)).nowrap();
      grid.child(row);
    }
    return grid;
  }

  // The standard tinted secondary face (Button.tint()).
  function snBtn(label: string, onClick: () => void): Button {
    // tint() defaults to 13px; match the panel body (14) so footer actions
    // aren't a step smaller than the form they confirm.
    return new Button(label).tint().size(16).nowrap().onClick(onClick);
  }

  // ── widget ↔ form-field marshaling ──
  // The config shaping / validation / persistence all live in store.ts; these
  // two helpers are the only widget-aware seam, moving plain strings across.

  /** Read the panel's widgets into plain form-field strings. */
  function collectFields(): NetFormFields {
    return {
      ip: ipInput.getValue(),
      mask: subnetMaskInput.getValue(),
      ip6: ip6Input.getValue(),
      prefix6: prefix6Input.getValue(),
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
    ip6Input.value(f.ip6);
    prefix6Input.value(f.prefix6);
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
    void refreshServiceRows();
  }

  function renderStatus(): void {
    const status = readStatus();
    vstatus.set(status);
    enableCheck.checked(status.enabled);
  }

  // ── event handlers ──

  async function onToggleEnabled(next: boolean): Promise<void> {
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
    .bindVisible(computed(() => tab.get() === "general"))
    .child(
      new FieldLabel()
        .flexRow()
        .gap(7)
        .cursor("pointer")
        .child(enableCheck)
        .child(new Span().text("Enable virtual network")),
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
      groupBox("IPv6 address")
        .child(
          alignedRows([
            ["IP address:", ip6Input],
            ["Subnet prefix length:", prefix6Input],
          ]),
        )
        .child(
          // "auto" derives this PC's keyed /64 from its identity; surface the
          // derived values so the sentinel isn't a mystery. Empty when manual.
          new Span()
            .size(13)
            .color(fg(0.6))
            .bindText(
              computed(() => {
                const s = vstatus.get();
                if (!s.gateway6Auto) return "";
                const parts: string[] = [];
                if (s.gateway6) parts.push(`gateway ${s.gateway6}`);
                if (s.prefix6) parts.push(`prefix ${s.prefix6}`);
                if (s.identityAddress) parts.push(`this PC ${s.identityAddress}`);
                return parts.length
                  ? `Automatic (this PC's address): ${parts.join(" · ")}`
                  : "Automatic (this PC's address)";
              }),
            ),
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
    .color(fg(0.95))
    .bg(accent(0.06))
    .border(accent(0.3))
    .padY(4)
    .padX(7)
    .outline("none")
    .resize("vertical")
    .minH(52)
    // base.css textarea:focus (0-1-1) also paints its inset accent outline
    // over the classic sheet's lower-specificity outline:none — restore it.
    .focusStyle((s) =>
      s
        .border(accent(0.65))
        .bg(accent(0.1))
        .outline(`1px solid ${accent(0.6)}`)
        .outlineOffset(-1),
    );

  const PORTS_EMPTY: VnetPort = { id: "\0empty", mac: "" };
  const portsList = each(
    computed(() => {
      const s = vstatus.get();
      return s.ports.length ? s.ports : [PORTS_EMPTY];
    }),
    (p) =>
      p === PORTS_EMPTY
        ? new Span()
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
            .child(new Span().text(`${p.id}  ${p.mac}`))
            // Slot state (#434): a port past the 8-slot tap pool waits and
            // auto-attaches when a slot frees — surface that instead of the
            // old silent no-network.
            .child(
              new Span()
                .size(14)
                .italic()
                .opacity(0.65)
                .text(p.waiting ? "— waiting for a network slot" : ""),
            ),
  )
    .flexCol()
    .gap(2)
    .minH(16);

  // The service table (#434 + the Host-services/YoreNet-proxy merge): ONE row
  // per listener, carrying both addresses it answers on — the gateway
  // (location) and, when the owning app declares a `proxy:` manifest, its
  // keyed yore6 address (identity). The merge lives in store.ts; this side is
  // just the grid. Rows with an empty `yore` genuinely have no keyed address
  // (9P, /Ctl register a gateway listener only).
  const serviceRows = signal<ServiceRow[]>([]);
  const serviceHint = signal("Loading…");

  /** Resolve this machine's key per identity family, then rebuild the rows. */
  async function refreshServiceRows(): Promise<void> {
    const s = vstatus.get();
    const keys: Record<string, string> = {};
    let hostname = "";
    try {
      const id = await getIdentity();
      hostname = id.hostname;
      keys[IDENTITY_NET_FS] = id.pubkey;
    } catch (e) {
      console.warn("[settings-network] net-fs identity:", e);
    }
    try {
      keys[IDENTITY_BUZZ] = (await loadOrCreate()).nostrPubkey;
    } catch (e) {
      console.warn("[settings-network] identity:", e);
    }
    serviceRows.set(
      buildServiceRows({
        gateway: s.gateway,
        services: s.services ?? [],
        bindings: s.yore6?.bindings ?? [],
        keys,
        hostname,
      }),
    );
    serviceHint.set(
      !s.enabled
        ? "Enable the virtual network (General tab) to offer these to guests."
        : "Guests reach a service at the gateway address, or — when the app is on YoreNet — at its keyed address, which also works from a peer's desktop. The name in a keyed address is a label; the hex key identifies the machine.",
    );
  }

  const servicesTable = new DataTable<ServiceRow>()
    .columns([
      {
        id: "status",
        header: "",
        width: 24,
        resizable: false,
        accessor: (r) => (r.listening ? "listening" : "not listening"),
        cell: (r) => new Dot(8).bg(r.listening ? success(1) : fg(0.3)),
      },
      { id: "label", header: "Service", width: 150, accessor: (r) => r.label },
      { id: "gateway", header: "Gateway", width: 118, accessor: (r) => r.gateway },
      {
        id: "yore",
        header: "YoreNet",
        width: 190,
        accessor: (r) => r.yore || "—",
      },
      {
        id: "copy",
        header: "",
        width: 52,
        sortable: false,
        resizable: false,
        accessor: () => "",
        cell: (r) => {
          const btn = new Button("Copy").tint().size(13).padY(1).padX(5).nowrap();
          // The keyed address is the one worth pasting when it exists; the
          // gateway address is the fallback for a gateway-only service.
          return btn.onClick(() => void onCopyText(r.yore || r.gateway, btn, "Copy"));
        },
      },
    ])
    .bindData(serviceRows)
    .persist("yore.settings-network.services")
    // Tall enough for the full built-in service set without an inner scroll;
    // the grid scrolls on its own once an app registers more.
    .h(240)
    .flexNone();

  // Host identity /128 (plan L9): the same site at the raw keyed address —
  // no DNS involved, so it works from a guest, from this pc, and from any
  // peer's guest alike.
  const identityUrl = computed(() => {
    const v6 = vstatus.get().identityAddress;
    return v6 ? `http://[${v6}]/` : "";
  });
  const identityUrlLabel = new Span()
    .size(16)
    .grow()
    .minW(0)
    .wordBreak("break-all")
    .bindText(computed(() => identityUrl.get() || "—"));
  const copyIdentityBtn = new Button("Copy")
    .tint()
    .nowrap()
    .bindDisabled(computed(() => !identityUrl.get()))
    .onClick(() => void onCopyText(identityUrl.get(), copyIdentityBtn, "Copy"));

  /** Copy `text`, flashing the button that triggered it back to `restore`. */
  async function onCopyText(text: string, btn: Button, restore: string): Promise<void> {
    if (!text) return;
    const nav = globalThis.navigator as { clipboard?: { writeText(s: string): Promise<void> } };
    try {
      await nav.clipboard?.writeText(text);
    } catch (e) {
      console.warn("[settings-network] clipboard:", e);
      return;
    }
    btn.text("Copied!").disabled(true);
    setTimeout(() => {
      btn.text(restore).disabled(false);
    }, 1200);
  }

  const LEASES_EMPTY: VnetLease = { ip: "\0empty", mac: "" };
  const leasesTbody = each(
    computed(() => {
      const s = vstatus.get();
      return s.leases.length ? s.leases : [LEASES_EMPTY];
    }),
    (lease) => {
      const tr = new TableRow();
      if (lease === LEASES_EMPTY) {
        // The classic .sn-leases-empty padding (6px 0) was dead — the
        // .sn-leases-table td rule (0-1-1) outranked it — so the real row
        // renders with the normal td padding, color, and bottom border.
        return tr.child(
          new TableCell()
            .attr("colspan", "3")
            .opacity(0.5)
            .italic()
            .align("center")
            .padT(2)
            .padR(5)
            .padB(2)
            .padL(0)
            .color(fg(0.9))
            .borderBottom(accent(0.08))
            .text("No leases."),
        );
      }
      for (const val of [lease.ip, lease.mac, lease.hostname ?? "—"]) {
        tr.child(
          new TableCell()
            .padT(2)
            .padR(5)
            .padB(2)
            .padL(0)
            .color(fg(0.9))
            .borderBottom(accent(0.08))
            .text(val),
        );
      }
      return tr;
    },
    new TableBody(),
  );

  const leasesTable = new Table()
    .wFull()
    .borderCollapse()
    .size(16)
    .child(
      new TableHead().child(
        new TableRow().children(
          ["IP", "MAC", "Hostname"].map((col) =>
            new TableHeaderCell()
              .align("left")
              .size(14)
              .opacity(0.6)
              .weight(400)
              .borderBottom(accent(0.2))
              .padT(1)
              .padR(5)
              .padB(2)
              .padL(0)
              .text(col),
          ),
        ),
      ),
    )
    .child(leasesTbody);

  const lanPanel = new Box()
    .flexCol()
    .gap(8)
    .grow()
    .scrollY()
    .padT(8)
    .padX(12)
    .padB(0)
    .bindVisible(computed(() => tab.get() === "lan"))
    .child(
      groupBox("DHCP server")
        .child(checkRow(dhcpServerCheck, "Enable DHCP Server"))
        .child(
          alignedRows([
            ["Start address:", dhcpStartInput.root],
            ["End address:", dhcpEndInput.root],
          ]),
        )
        .child(new Label().size(14).opacity(0.6).mT(4).text("Leases"))
        .child(leasesTable),
    )
    .child(
      groupBox("Router Advertisements")
        .child(checkRow(raCheck, "Enable Router Advertisements"))
        .child(
          new Span()
            .size(14)
            .color(fg(0.55))
            .mT(2)
            .text(
              "When on, guests SLAAC under this host's IPv6 prefix and install a default route via the gateway.",
            ),
        ),
    )
    .child(groupBox("DNS records").child(dnsRecordsArea))
    // Attached guest NICs — who's on the LAN, which is this tab's subject.
    // (It used to hang off the Host services box, where it was a stray.)
    .child(groupBox("Attached ports").child(portsList));

  // ── YoreNet tab (what a guest can reach on this desktop) ──
  // One table, not two lists: a gateway listener and a yore6 proxy binding are
  // the same service reached two ways (see store.ts's buildServiceRows), so
  // splitting them into "Host services" and "YoreNet proxy" sections showed
  // most rows twice under different headings.

  const yorenetPanel = new Box()
    .flexCol()
    .gap(8)
    .grow()
    .scrollY()
    .padT(8)
    .padX(12)
    .padB(0)
    .bindVisible(computed(() => tab.get() === "yorenet"))
    .child(
      groupBox("Services")
        .child(servicesTable)
        .child(new Span().size(14).color(fg(0.55)).mT(2).bindText(serviceHint)),
    )
    .child(
      // Not a service — the machine itself, addressable with no DNS at all.
      groupBox("This machine")
        .child(new Label().size(14).opacity(0.6).text("Identity address (IPv6)"))
        .child(
          new Box()
            .flexRow()
            .gap(8)
            .items("start")
            .child(identityUrlLabel)
            .child(copyIdentityBtn.flexNone()),
        )
        .child(
          new Span()
            .size(14)
            .color(fg(0.55))
            .mT(2)
            .text(
              "This PC's keyed /128. Surf answers here with no DNS name involved — from a guest, from this PC, or from a peer's guest alike.",
            ),
        ),
    );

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
    .placeholder("Paste your API token")
    .value(wanInit.credentials?.password ?? "")
    .onInput((v) => wanToken.set(v))
    .onBlur(() => void onEditToken());
  // Your own Wisp gateway (#799). Persisted on blur like the token field, so
  // the uplink isn't cycled on every keystroke of a half-typed URL.
  const customUrlInput = new Input()
    .placeholder("wss://relay.example.com/")
    .value(wanInit.custom?.url ?? "")
    .onInput((v) => wanCustomUrl.set(v))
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
    if (!isEnabled()) return "Enable the virtual network (General tab) to route traffic.";
    if (s.wanError) return s.wanError;
    if (!w || !w.up) return "Uplink off.";
    const flows = w.tcpFlows + w.udpFlows;
    return w.connected
      ? `Connected — ${flows} active flow${flows !== 1 ? "s" : ""}.`
      : "Connecting to the gateway…";
  });
  const wanDotColor = computed(() => {
    const s = vstatus.get();
    if (s.wanError) return accent(0.9);
    const w = s.wan;
    if (w?.connected) return success(1);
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
    .bindVisible(computed(() => tab.get() === "internet"))
    .child(
      new FieldLabel()
        .flexRow()
        .gap(7)
        .cursor("pointer")
        .child(wanCheck)
        .child(new Span().text("Route guest traffic to the internet (Wisp uplink)")),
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
            .child(new Dot(8).bindColor(computed(() => (udpCap.get().ok ? success(1) : warn(1)))))
            .child(
              new Span()
                .size(14)
                .color(fg(0.7))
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
          new Span()
            .size(14)
            .color(fg(0.6))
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
            .text(
              "Off-LAN IPv4 and IPv6 are terminated locally and re-originated as Wisp streams to the selected gateway. The relay carries your traffic; end-to-end TLS keeps content encrypted. Demo servers are best-effort (often IPv4-only egress).",
            ),
        ),
    )
    .child(
      groupBox("Status")
        .child(
          new Box()
            .flexRow()
            .gap(7)
            .items("center")
            .child(new Dot(9).bindColor(wanDotColor))
            .child(new Span().size(16).color(fg(0.85)).bindText(wanStatusText)),
        )
        .child(
          new Span()
            .size(14)
            .color(accent(0.9))
            .mT(2)
            .bindText(wanError)
            .bindVisible(computed(() => !!wanError.get())),
        ),
    );

  // ── button row + status bar ──

  const btnRow = new Box()
    .flexRow()
    .justify("end")
    .gap(6)
    .padY(8)
    .padX(12)
    .borderTop(accent(0.15))
    .flexNone()
    .child(
      // Inline validation banner — Notice bakes the info tone (accent border-
      // left + tint); size/padding/grow stay per-caller layout overrides.
      new Notice("info")
        .color(accent(1))
        .size(14)
        .padY(2)
        .padX(6)
        .grow()
        .mR(4)
        .bindText(validation)
        .bindVisible(computed(() => !!validation.get())),
    )
    .child(
      new Span()
        .size(14)
        .opacity(0.75)
        .color(accent(0.9))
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
    const waitingNote = waitingCount ? `, ${waitingCount} waiting for a slot` : "";
    const v6 = s.gateway6 ? ` · ${s.gateway6}` : "";
    return `Gateway ${s.gateway}${v6} — ${portCount} port${portCount !== 1 ? "s" : ""}, ${leaseCount} lease${leaseCount !== 1 ? "s" : ""}${waitingNote}`;
  });

  const root = new Window(cx.chrome)
    .title("TCP/IP")
    .fill()
    .clip()
    .size(16)
    .color(fg(0.9))
    .child(
      new Tabs(
        [
          { value: "general", label: "General" },
          { value: "lan", label: "LAN" },
          { value: "yorenet", label: "YoreNet" },
          { value: "internet", label: "Internet" },
        ],
        tab,
      )
        .flexNone()
        .padT(8)
        .padX(12)
        .padB(0),
    )
    .child(generalPanel)
    .child(lanPanel)
    .child(yorenetPanel)
    .child(internetPanel)
    .child(btnRow)
    .child(new StatusBar().flexNone().wFull().child(new Span().bindText(statusBarText)));

  onCleanup(
    on(TOPIC_VNET_STATE, () => {
      renderStatus();
      void refreshServiceRows();
    }),
  );
  refresh();

  return { root, refresh };
}

export function buildNetworkView(chrome: WindowChrome, hooks: Hooks): NetworkView {
  const { refresh, dispose } = mountView(chrome, (cx) => networkView(cx, hooks));
  return { refresh, dispose };
}
