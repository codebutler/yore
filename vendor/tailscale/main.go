//go:build js && wasm

// Yore Tailscale engine (Go -> WebAssembly).
//
// Runs Tailscale's userspace WireGuard + control-plane + DERP-over-WebSocket
// stack against a raw-IP tun.Device bridged to JavaScript. There is no gVisor
// netstack here: Yore's virtual network (lwIP) is the one TCP/IP stack, and
// this module owns only the WireGuard tunnel, control session, and NetMap.
//
// Exposes globalThis.__yoreTailscale = { create(config) -> handle }.
package main

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/netip"
	"os"
	"strings"
	"sync"
	"syscall/js"
	"time"

	"github.com/tailscale/wireguard-go/tun"
	"tailscale.com/control/controlclient"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnlocal"
	"tailscale.com/ipn/store/mem"
	"tailscale.com/net/netns"
	"tailscale.com/net/tsdial"
	"tailscale.com/tailcfg"
	"tailscale.com/tsd"
	"tailscale.com/types/logid"
	"tailscale.com/types/netmap"
	"tailscale.com/wgengine"
	"tailscale.com/wgengine/router"
)

const tunMTU = 1280

func main() {
	api := map[string]any{
		"create": js.FuncOf(func(this js.Value, args []js.Value) any {
			if len(args) != 1 {
				return rejectedPromise("usage: create(config)")
			}
			cfg := args[0]
			return makePromise(func() (any, error) {
				return createInstance(cfg)
			})
		}),
	}
	js.Global().Set("__yoreTailscale", api)
	// Keep Go runtime alive to service JS callbacks.
	select {}
}

// jsTunDevice implements wireguard-go's tun.Device over a raw-IP channel pair.
// Outbound packets arrive from JS via pushPacket() and are read by wireguard-go.
// Inbound decrypted packets are written by wireguard-go and delivered to JS via onPacket.
type jsTunDevice struct {
	outbound chan []byte
	events   chan tun.Event
	closed   chan struct{}
	closeMu  sync.Mutex
	isClosed bool

	onPacketMu sync.Mutex
	onPacket   js.Value
}

func newJsTunDevice(onPacket js.Value) *jsTunDevice {
	ev := make(chan tun.Event, 1)
	ev <- tun.EventUp
	return &jsTunDevice{
		outbound: make(chan []byte, 256),
		events:   ev,
		closed:   make(chan struct{}),
		onPacket: onPacket,
	}
}

func (d *jsTunDevice) pushPacket(pkt []byte) {
	if len(pkt) == 0 {
		return
	}
	select {
	case <-d.closed:
		return
	case d.outbound <- pkt:
	default:
		// Drop on backpressure rather than stalling the worker's JS event loop.
	}
}

func (d *jsTunDevice) File() *os.File { return nil }

func (d *jsTunDevice) Read(bufs [][]byte, sizes []int, offset int) (int, error) {
	select {
	case <-d.closed:
		return 0, io.EOF
	case pkt, ok := <-d.outbound:
		if !ok {
			return 0, io.EOF
		}
		if len(bufs) == 0 || offset+len(pkt) > len(bufs[0]) {
			return 0, nil
		}
		n := copy(bufs[0][offset:], pkt)
		sizes[0] = n
		return 1, nil
	}
}

func (d *jsTunDevice) Write(bufs [][]byte, offset int) (int, error) {
	select {
	case <-d.closed:
		return 0, os.ErrClosed
	default:
	}
	d.onPacketMu.Lock()
	defer d.onPacketMu.Unlock()
	if d.onPacket.IsUndefined() || d.onPacket.IsNull() {
		return len(bufs), nil
	}
	uint8ArrayCtor := js.Global().Get("Uint8Array")
	for _, buf := range bufs {
		if offset >= len(buf) {
			continue
		}
		pkt := buf[offset:]
		jsArr := uint8ArrayCtor.New(len(pkt))
		js.CopyBytesToJS(jsArr, pkt)
		d.onPacket.Invoke(jsArr)
	}
	return len(bufs), nil
}

func (d *jsTunDevice) MTU() (int, error)        { return tunMTU, nil }
func (d *jsTunDevice) Name() (string, error)    { return "tailscale0", nil }
func (d *jsTunDevice) Events() <-chan tun.Event { return d.events }
func (d *jsTunDevice) BatchSize() int           { return 1 }

func (d *jsTunDevice) Close() error {
	d.closeMu.Lock()
	defer d.closeMu.Unlock()
	if d.isClosed {
		return nil
	}
	d.isClosed = true
	close(d.closed)
	close(d.events)
	return nil
}

// jsStateStore persists Tailscale machine/node keys via JS callbacks.
type jsStateStore struct {
	mu      sync.Mutex
	backing js.Value
}

func (s *jsStateStore) ReadState(id ipn.StateKey) ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v := s.backing.Call("get", string(id))
	if v.IsNull() || v.IsUndefined() {
		return nil, ipn.ErrStateNotExist
	}
	raw := v.String()
	if raw == "" {
		return nil, ipn.ErrStateNotExist
	}
	return hex.DecodeString(raw)
}

func (s *jsStateStore) WriteState(id ipn.StateKey, bs []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.backing.Call("set", string(id), hex.EncodeToString(bs))
	return nil
}

var stateNames = map[ipn.State]string{
	ipn.NoState:          "NoState",
	ipn.InUseOtherUser:   "InUseOtherUser",
	ipn.NeedsLogin:       "NeedsLogin",
	ipn.NeedsMachineAuth: "NeedsMachineAuth",
	ipn.Stopped:          "Stopped",
	ipn.Starting:         "Starting",
	ipn.Running:          "Running",
}

type netMapSnapshot struct {
	TailnetName    string            `json:"tailnetName"`
	MagicDNSSuffix string            `json:"magicDNSSuffix"`
	MagicDNSEnabled bool             `json:"magicDNSEnabled"`
	Self           selfNodeSnapshot  `json:"self"`
	Peers          []peerSnapshot    `json:"peers"`
	ExtraRecords   []extraDNSRecord  `json:"extraRecords,omitempty"`
	SubnetRoutes   []string          `json:"subnetRoutes,omitempty"`
	LockedOut      bool              `json:"lockedOut,omitempty"`
}

type selfNodeSnapshot struct {
	Name          string   `json:"name"`
	HostName      string   `json:"hostName"`
	Addresses     []string `json:"addresses"`
	Online        bool     `json:"online"`
	MachineStatus string   `json:"machineStatus"`
}

type peerSnapshot struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	HostName  string   `json:"hostName"`
	OS        string   `json:"os"`
	Addresses []string `json:"addresses"`
	Online    bool     `json:"online"`
}

type extraDNSRecord struct {
	Name  string `json:"name"`
	Type  string `json:"type"`
	Value string `json:"value"`
}

var machineStatusNames = map[tailcfg.MachineStatus]string{
	tailcfg.MachineUnknown:      "MachineUnknown",
	tailcfg.MachineUnauthorized: "MachineUnauthorized",
	tailcfg.MachineAuthorized:   "MachineAuthorized",
	tailcfg.MachineInvalid:      "MachineInvalid",
}

func buildNetMapSnapshot(nm *netmap.NetworkMap) netMapSnapshot {
	selfAddrs := make([]string, 0, nm.GetAddresses().Len())
	for _, p := range nm.GetAddresses().All() {
		selfAddrs = append(selfAddrs, p.Addr().String())
	}
	selfHost := ""
	selfOnline := false
	if nm.SelfNode.Valid() {
		selfHost = nm.SelfNode.Hostinfo().Hostname()
		if v, ok := nm.SelfNode.Online().GetOk(); ok {
			selfOnline = v
		}
	}

	routeSeen := map[string]struct{}{}
	var subnetRoutes []string
	peers := make([]peerSnapshot, 0, len(nm.Peers))
	for _, p := range nm.Peers {
		addrs := make([]string, 0, p.Addresses().Len())
		for _, a := range p.Addresses().All() {
			addrs = append(addrs, a.Addr().String())
		}
		online := false
		if v, ok := p.Online().GetOk(); ok {
			online = v
		}
		name := p.Name()
		hostName := p.Hostinfo().Hostname()
		if name == "" {
			name = hostName
		}
		peers = append(peers, peerSnapshot{
			ID:        fmt.Sprintf("%d", p.ID()),
			Name:      strings.TrimSuffix(name, "."),
			HostName:  hostName,
			OS:        p.Hostinfo().OS(),
			Addresses: addrs,
			Online:    online,
		})
		// Collect peer-advertised non-default subnet routes (no exit node /0).
		for _, r := range p.PrimaryRoutes().All() {
			if r.Bits() == 0 {
				continue
			}
			txt := r.String()
			if _, ok := routeSeen[txt]; !ok {
				routeSeen[txt] = struct{}{}
				subnetRoutes = append(subnetRoutes, txt)
			}
		}
	}

	var extras []extraDNSRecord
	for _, rec := range nm.DNS.ExtraRecords {
		extras = append(extras, extraDNSRecord{
			Name:  strings.TrimSuffix(rec.Name, "."),
			Type:  rec.Type,
			Value: rec.Value,
		})
	}

	return netMapSnapshot{
		TailnetName:     nm.DomainName(),
		MagicDNSSuffix:  nm.MagicDNSSuffix(),
		MagicDNSEnabled: nm.DNS.Proxied,
		Self: selfNodeSnapshot{
			Name:          strings.TrimSuffix(nm.Name, "."),
			HostName:      selfHost,
			Addresses:     selfAddrs,
			Online:        selfOnline,
			MachineStatus: machineStatusNames[nm.GetMachineStatus()],
		},
		Peers:        peers,
		ExtraRecords: extras,
		SubnetRoutes: subnetRoutes,
		LockedOut:    nm.TKAEnabled && nm.SelfNode.Valid() && nm.SelfNode.KeySignature().Len() == 0,
	}
}

func createInstance(jsConfig js.Value) (map[string]any, error) {
	netns.SetEnabled(false)

	var store ipn.StateStore
	if jsStore := jsConfig.Get("stateStorage"); !jsStore.IsUndefined() && !jsStore.IsNull() {
		store = &jsStateStore{backing: jsStore}
	} else {
		store = new(mem.Store)
	}

	controlURL := ipn.DefaultControlURL
	if v := jsConfig.Get("controlURL"); v.Type() == js.TypeString && v.String() != "" {
		controlURL = v.String()
	}

	hostname := "yore"
	if v := jsConfig.Get("hostname"); v.Type() == js.TypeString && v.String() != "" {
		hostname = v.String()
	}

	authKey := ""
	if v := jsConfig.Get("authKey"); v.Type() == js.TypeString {
		authKey = v.String()
	}

	debugLog := false
	if v := jsConfig.Get("debug"); v.Type() == js.TypeBoolean {
		debugLog = v.Bool()
	}
	onLog := jsConfig.Get("onLog")
	logf := func(format string, args ...any) {
		if !debugLog {
			return
		}
		msg := fmt.Sprintf(format, args...)
		if onLog.Type() == js.TypeFunction {
			onLog.Invoke(msg)
		} else {
			js.Global().Get("console").Call("log", "[tailscale]", msg)
		}
	}

	tunDev := newJsTunDevice(jsConfig.Get("onPacket"))

	sys := new(tsd.System)
	sys.Set(store)
	dialer := &tsdial.Dialer{Logf: logf}

	eng, err := wgengine.NewUserspaceEngine(logf, wgengine.Config{
		Tun:           tunDev,
		Router:        router.NewFake(logf),
		Dialer:        dialer,
		SetSubsystem:  sys.Set,
		ControlKnobs:  sys.ControlKnobs(),
		HealthTracker: sys.HealthTracker(),
		Metrics:       sys.UserMetricsRegistry(),
	})
	if err != nil {
		_ = tunDev.Close()
		return nil, fmt.Errorf("wgengine: %w", err)
	}
	sys.Set(eng)
	sys.Tun.Get().Start()

	var pubLogID logid.PublicID
	lb, err := ipnlocal.NewLocalBackend(logf, pubLogID, sys, controlclient.LoginDefault)
	if err != nil {
		eng.Close()
		_ = tunDev.Close()
		return nil, fmt.Errorf("ipnlocal: %w", err)
	}

	onState := jsConfig.Get("onState")
	onNetMap := jsConfig.Get("onNetMap")
	onBrowseToURL := jsConfig.Get("onBrowseToURL")
	onError := jsConfig.Get("onError")

	emitState := func(s ipn.State) {
		if onState.Type() == js.TypeFunction {
			name, ok := stateNames[s]
			if !ok {
				name = fmt.Sprintf("State(%d)", int(s))
			}
			onState.Invoke(name)
		}
	}

	lb.SetNotifyCallback(func(n ipn.Notify) {
		defer func() {
			if r := recover(); r != nil && onError.Type() == js.TypeFunction {
				onError.Invoke(fmt.Sprint(r))
			}
		}()
		if n.ErrMessage != nil && *n.ErrMessage != "" && onError.Type() == js.TypeFunction {
			onError.Invoke(*n.ErrMessage)
		}
		if n.State != nil {
			emitState(*n.State)
		}
		if nm := n.NetMap; nm != nil && onNetMap.Type() == js.TypeFunction {
			snap := buildNetMapSnapshot(nm)
			if raw, err := json.Marshal(snap); err == nil {
				onNetMap.Invoke(string(raw))
			}
		}
		if n.BrowseToURL != nil && *n.BrowseToURL != "" && onBrowseToURL.Type() == js.TypeFunction {
			onBrowseToURL.Invoke(*n.BrowseToURL)
		}
	})

	var shutdownOnce sync.Once
	shutdown := func() {
		shutdownOnce.Do(func() {
			lb.Shutdown()
			_ = tunDev.Close()
		})
	}

	var startOnce sync.Once
	start := func() {
		startOnce.Do(func() {
			go func() {
				prefs := ipn.NewPrefs()
				prefs.ControlURL = controlURL
				prefs.RouteAll = true
				prefs.WantRunning = true
				prefs.Hostname = hostname
				prefs.CorpDNS = true
				prefs.ExitNodeID = ""
				prefs.ExitNodeIP = netip.Addr{}
				err := lb.Start(ipn.Options{
					UpdatePrefs: prefs,
					AuthKey:     authKey,
				})
				if err != nil && !errors.Is(err, context.Canceled) && onError.Type() == js.TypeFunction {
					onError.Invoke(err.Error())
				}
			}()
		})
	}

	return map[string]any{
		"start": js.FuncOf(func(this js.Value, args []js.Value) any {
			start()
			return nil
		}),
		"sendPacket": js.FuncOf(func(this js.Value, args []js.Value) any {
			if len(args) != 1 {
				return nil
			}
			src := args[0]
			n := src.Get("byteLength").Int()
			if n <= 0 || n > 65535 {
				return nil
			}
			buf := make([]byte, n)
			js.CopyBytesToGo(buf, src)
			tunDev.pushPacket(buf)
			return nil
		}),
		"login": js.FuncOf(func(this js.Value, args []js.Value) any {
			go lb.StartLoginInteractive(context.Background())
			return nil
		}),
		"loginWithAuthKey": js.FuncOf(func(this js.Value, args []js.Value) any {
			if len(args) != 1 || args[0].Type() != js.TypeString {
				return nil
			}
			key := args[0].String()
			go func() {
				prefs := ipn.NewPrefs()
				prefs.ControlURL = controlURL
				prefs.RouteAll = true
				prefs.WantRunning = true
				prefs.Hostname = hostname
				prefs.CorpDNS = true
				if err := lb.Start(ipn.Options{
					UpdatePrefs: prefs,
					AuthKey:     key,
				}); err != nil && onError.Type() == js.TypeFunction {
					onError.Invoke(err.Error())
				}
			}()
			return nil
		}),
		"logout": js.FuncOf(func(this js.Value, args []js.Value) any {
			go func() {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				if err := lb.Logout(ctx); err != nil && onError.Type() == js.TypeFunction {
					onError.Invoke(err.Error())
				}
			}()
			return nil
		}),
		"stop": js.FuncOf(func(this js.Value, args []js.Value) any {
			go shutdown()
			return nil
		}),
	}, nil
}

func makePromise(fn func() (any, error)) js.Value {
	handler := js.FuncOf(func(this js.Value, args []js.Value) any {
		resolve, reject := args[0], args[1]
		go func() {
			res, err := fn()
			if err != nil {
				reject.Invoke(js.Global().Get("Error").New(err.Error()))
				return
			}
			resolve.Invoke(res)
		}()
		return nil
	})
	return js.Global().Get("Promise").New(handler)
}

func rejectedPromise(msg string) js.Value {
	return js.Global().Get("Promise").Call("reject", js.Global().Get("Error").New(msg))
}
