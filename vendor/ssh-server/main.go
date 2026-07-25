//go:build js && wasm

// SSH server for pc's shell-server: OpenSSH-compatible shell+PTY over a
// JS-supplied byte duplex (vnet TcpConn). JS accepts TCP on :22 and hands
// each connection to serve().
package main

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/binary"
	"encoding/pem"
	"fmt"
	"io"
	"net"
	"syscall/js"
	"time"

	"golang.org/x/crypto/ssh"
)

func main() {
	js.Global().Set("__cbSshServer", js.ValueOf(map[string]any{
		"serve":           js.FuncOf(jsServe),
		"generateHostKey": js.FuncOf(jsGenerateHostKey),
	}))
	select {}
}

func jsError(err error) map[string]any {
	return map[string]any{"error": err.Error()}
}

// generateHostKey() → { pem: string } | { error }
func jsGenerateHostKey(this js.Value, args []js.Value) any {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		return jsError(err)
	}
	der := x509.MarshalPKCS1PrivateKey(key)
	block := &pem.Block{Type: "RSA PRIVATE KEY", Bytes: der}
	return map[string]any{"pem": string(pem.EncodeToMemory(block))}
}

// serve(opts) — see js/shell-server/ssh.ts for the opts shape.
// Returns a Promise that resolves when the SSH connection ends.
func jsServe(this js.Value, args []js.Value) any {
	if len(args) < 1 {
		return promiseReject("serve: missing opts")
	}
	opts := args[0]
	return promiseOf(func(resolve, reject js.Value) {
		go func() {
			if err := serveConn(opts); err != nil {
				reject.Invoke(err.Error())
				return
			}
			resolve.Invoke(js.Null())
		}()
	})
}

func serveConn(opts js.Value) error {
	hostKeyPem := opts.Get("hostKeyPem").String()
	password := ""
	if v := opts.Get("password"); v.Truthy() {
		password = v.String()
	}

	signer, err := ssh.ParsePrivateKey([]byte(hostKeyPem))
	if err != nil {
		return fmt.Errorf("host key: %w", err)
	}

	cfg := &ssh.ServerConfig{}
	if password != "" {
		cfg.PasswordCallback = func(c ssh.ConnMetadata, pass []byte) (*ssh.Permissions, error) {
			if string(pass) == password {
				return nil, nil
			}
			return nil, fmt.Errorf("auth failed")
		}
	} else {
		// LAN-trust: encrypt + host key, but no user auth.
		cfg.NoClientAuth = true
	}
	cfg.AddHostKey(signer)

	conn := newJSConn(opts)
	_, chans, reqs, err := ssh.NewServerConn(conn, cfg)
	if err != nil {
		_ = conn.Close()
		return err
	}
	go ssh.DiscardRequests(reqs)

	for newCh := range chans {
		if newCh.ChannelType() != "session" {
			_ = newCh.Reject(ssh.UnknownChannelType, "only session")
			continue
		}
		ch, requests, err := newCh.Accept()
		if err != nil {
			continue
		}
		go handleSession(ch, requests, opts)
	}
	return nil
}

func handleSession(ch ssh.Channel, requests <-chan *ssh.Request, opts js.Value) {
	defer ch.Close()

	var cols, rows = 80, 24
	var resizeCb js.Value
	gotShell := false

	for req := range requests {
		switch req.Type {
		case "pty-req":
			if c, r, ok := parsePtyReq(req.Payload); ok {
				cols, rows = c, r
			}
			_ = req.Reply(true, nil)
		case "window-change":
			if len(req.Payload) >= 8 {
				cols = int(binary.BigEndian.Uint32(req.Payload[0:4]))
				rows = int(binary.BigEndian.Uint32(req.Payload[4:8]))
				if resizeCb.Truthy() {
					resizeCb.Invoke(cols, rows)
				}
			}
			if req.WantReply {
				_ = req.Reply(true, nil)
			}
		case "shell", "exec":
			if gotShell {
				_ = req.Reply(false, nil)
				continue
			}
			gotShell = true
			_ = req.Reply(true, nil)
			runShell(ch, opts, cols, rows, &resizeCb)
			return
		default:
			if req.WantReply {
				_ = req.Reply(false, nil)
			}
		}
	}
}

func parsePtyReq(payload []byte) (cols, rows int, ok bool) {
	// string TERM (uint32 len + bytes), then 4× uint32 dims.
	if len(payload) < 4 {
		return 0, 0, false
	}
	termLen := int(binary.BigEndian.Uint32(payload[0:4]))
	off := 4 + termLen
	if termLen < 0 || off+8 > len(payload) {
		return 0, 0, false
	}
	cols = int(binary.BigEndian.Uint32(payload[off : off+4]))
	rows = int(binary.BigEndian.Uint32(payload[off+4 : off+8]))
	if cols <= 0 || rows <= 0 {
		return 0, 0, false
	}
	return cols, rows, true
}

func runShell(ch ssh.Channel, opts js.Value, cols, rows int, resizeCb *js.Value) {
	onShell := opts.Get("onShell")
	if !onShell.Truthy() {
		_, _ = ch.Write([]byte("ssh: no onShell handler\r\n"))
		return
	}

	done := make(chan struct{})

	session := map[string]any{
		"cols": cols,
		"rows": rows,
		"write": js.FuncOf(func(this js.Value, args []js.Value) any {
			if len(args) < 1 {
				return nil
			}
			u8 := args[0]
			n := u8.Get("byteLength").Int()
			buf := make([]byte, n)
			js.CopyBytesToGo(buf, u8)
			_, _ = ch.Write(buf)
			return nil
		}),
		"onData": js.FuncOf(func(this js.Value, args []js.Value) any {
			if len(args) < 1 || !args[0].Truthy() {
				return nil
			}
			cb := args[0]
			go func() {
				defer close(done)
				buf := make([]byte, 4096)
				for {
					n, err := ch.Read(buf)
					if n > 0 {
						dst := js.Global().Get("Uint8Array").New(n)
						js.CopyBytesToJS(dst, buf[:n])
						cb.Invoke(dst)
					}
					if err != nil {
						return
					}
				}
			}()
			return nil
		}),
		"onResize": js.FuncOf(func(this js.Value, args []js.Value) any {
			if len(args) >= 1 {
				*resizeCb = args[0]
			}
			return nil
		}),
		"close": js.FuncOf(func(this js.Value, args []js.Value) any {
			_ = ch.Close()
			return nil
		}),
	}

	onShell.Invoke(js.ValueOf(session))
	<-done
}

// ── JS duplex → net.Conn ─────────────────────────────────────────────

type jsConn struct {
	opts   js.Value
	reader *io.PipeReader
	writer *io.PipeWriter
	closed bool
}

func newJSConn(opts js.Value) *jsConn {
	pr, pw := io.Pipe()
	c := &jsConn{opts: opts, reader: pr, writer: pw}
	go func() {
		readFn := opts.Get("read")
		for {
			result, err := awaitPromise(readFn.Invoke())
			if err != nil {
				_ = pw.CloseWithError(err)
				return
			}
			if result.IsNull() || result.IsUndefined() {
				_ = pw.Close()
				return
			}
			n := result.Get("byteLength").Int()
			if n == 0 {
				continue
			}
			buf := make([]byte, n)
			js.CopyBytesToGo(buf, result)
			if _, werr := pw.Write(buf); werr != nil {
				return
			}
		}
	}()
	return c
}

func (c *jsConn) Read(b []byte) (int, error) { return c.reader.Read(b) }
func (c *jsConn) Write(b []byte) (int, error) {
	u8 := js.Global().Get("Uint8Array").New(len(b))
	js.CopyBytesToJS(u8, b)
	c.opts.Get("write").Invoke(u8)
	return len(b), nil
}
func (c *jsConn) Close() error {
	if c.closed {
		return nil
	}
	c.closed = true
	_ = c.writer.Close()
	_ = c.reader.Close()
	closeFn := c.opts.Get("close")
	if closeFn.Truthy() {
		closeFn.Invoke()
	}
	return nil
}
func (c *jsConn) LocalAddr() net.Addr                 { return jsAddr("ssh-local") }
func (c *jsConn) RemoteAddr() net.Addr                { return jsAddr("ssh-remote") }
func (c *jsConn) SetDeadline(t time.Time) error       { return nil }
func (c *jsConn) SetReadDeadline(t time.Time) error   { return nil }
func (c *jsConn) SetWriteDeadline(t time.Time) error  { return nil }

type jsAddr string

func (a jsAddr) Network() string { return "js" }
func (a jsAddr) String() string  { return string(a) }

func promiseOf(fn func(resolve, reject js.Value)) js.Value {
	ctor := js.Global().Get("Promise")
	return ctor.New(js.FuncOf(func(this js.Value, args []js.Value) any {
		fn(args[0], args[1])
		return nil
	}))
}

func promiseReject(msg string) js.Value {
	return promiseOf(func(resolve, reject js.Value) {
		reject.Invoke(msg)
	})
}

func awaitPromise(p js.Value) (js.Value, error) {
	done := make(chan struct{})
	var result js.Value
	var err error
	then := js.FuncOf(func(this js.Value, args []js.Value) any {
		result = args[0]
		close(done)
		return nil
	})
	catch := js.FuncOf(func(this js.Value, args []js.Value) any {
		err = fmt.Errorf("%v", args[0])
		close(done)
		return nil
	})
	p.Call("then", then).Call("catch", catch)
	<-done
	then.Release()
	catch.Release()
	return result, err
}
