//go:build js && wasm

// SSH client for pc's shell: OpenSSH-compatible shell+PTY over a JS-supplied
// byte duplex (vnet hostConnect). JS dials TCP, hands the conn to dial(), and
// bridges the resulting session's stdio to the terminal.
package main

import (
	"fmt"
	"io"
	"net"
	"syscall/js"
	"time"

	"golang.org/x/crypto/ssh"
)

func main() {
	js.Global().Set("__cbSshClient", js.ValueOf(map[string]any{
		"dial": js.FuncOf(jsDial),
	}))
	select {}
}

// dial(opts) → Promise
// opts: {
//   user, password?, cols, rows,
//   read: () => Promise<Uint8Array|null>,
//   write: (u8) => void,
//   close: () => void,
//   onData: (u8) => void,
//   onClose: () => void,
//   stdinRead: () => Promise<Uint8Array|null>,
// }
func jsDial(this js.Value, args []js.Value) any {
	if len(args) < 1 {
		return promiseReject("dial: missing opts")
	}
	opts := args[0]
	return promiseOf(func(resolve, reject js.Value) {
		go func() {
			if err := dialConn(opts); err != nil {
				reject.Invoke(err.Error())
				return
			}
			resolve.Invoke(js.Null())
		}()
	})
}

func dialConn(opts js.Value) error {
	user := "user"
	if v := opts.Get("user"); v.Truthy() {
		user = v.String()
	}
	password := ""
	if v := opts.Get("password"); v.Truthy() {
		password = v.String()
	}
	cols, rows := 80, 24
	if v := opts.Get("cols"); v.Truthy() {
		cols = v.Int()
	}
	if v := opts.Get("rows"); v.Truthy() {
		rows = v.Int()
	}

	conn := &jsConn{opts: opts}
	cfg := &ssh.ClientConfig{
		User: user,
		// Go's client tries "none" before configured methods; shell-server's
		// NoClientAuth accepts it. Password is a fallback for passworded hosts.
		Auth:            []ssh.AuthMethod{ssh.Password(password)},
		HostKeyCallback: ssh.InsecureIgnoreHostKey(), // LAN-trust
		Timeout:         30 * time.Second,
	}

	c, chans, reqs, err := ssh.NewClientConn(conn, "pc", cfg)
	if err != nil {
		_ = conn.Close()
		return fmt.Errorf("ssh handshake: %w", err)
	}
	client := ssh.NewClient(c, chans, reqs)
	defer client.Close()

	session, err := client.NewSession()
	if err != nil {
		return fmt.Errorf("session: %w", err)
	}
	defer session.Close()

	if err := session.RequestPty("xterm-256color", rows, cols, ssh.TerminalModes{
		ssh.ECHO:          1,
		ssh.TTY_OP_ISPEED: 14400,
		ssh.TTY_OP_OSPEED: 14400,
	}); err != nil {
		return fmt.Errorf("pty: %w", err)
	}

	stdout, err := session.StdoutPipe()
	if err != nil {
		return err
	}
	stderr, err := session.StderrPipe()
	if err != nil {
		return err
	}
	stdin, err := session.StdinPipe()
	if err != nil {
		return err
	}

	if err := session.Shell(); err != nil {
		return fmt.Errorf("shell: %w", err)
	}

	onData := opts.Get("onData")
	copyOut := func(r io.Reader) {
		buf := make([]byte, 4096)
		for {
			n, err := r.Read(buf)
			if n > 0 && onData.Truthy() {
				u8 := js.Global().Get("Uint8Array").New(n)
				js.CopyBytesToJS(u8, buf[:n])
				onData.Invoke(u8)
			}
			if err != nil {
				return
			}
		}
	}
	go copyOut(stdout)
	go copyOut(stderr)

	stdinRead := opts.Get("stdinRead")
	done := make(chan struct{})
	go func() {
		defer close(done)
		defer stdin.Close()
		for stdinRead.Truthy() {
			v, ok := awaitPromise(stdinRead.Invoke())
			if !ok || !v.Truthy() {
				return
			}
			n := v.Get("byteLength").Int()
			if n <= 0 {
				continue
			}
			buf := make([]byte, n)
			js.CopyBytesToGo(buf, v)
			if _, err := stdin.Write(buf); err != nil {
				return
			}
		}
	}()

	waitErr := session.Wait()
	<-done
	if onClose := opts.Get("onClose"); onClose.Truthy() {
		onClose.Invoke()
	}
	return waitErr
}

func awaitPromise(promise js.Value) (js.Value, bool) {
	ch := make(chan js.Value, 1)
	var then, catch js.Func
	then = js.FuncOf(func(this js.Value, args []js.Value) any {
		if len(args) > 0 {
			ch <- args[0]
		} else {
			ch <- js.Null()
		}
		return nil
	})
	catch = js.FuncOf(func(this js.Value, args []js.Value) any {
		ch <- js.Null()
		return nil
	})
	promise.Call("then", then).Call("catch", catch)
	v := <-ch
	then.Release()
	catch.Release()
	return v, v.Truthy()
}

// jsConn adapts the JS duplex into net.Conn for ssh.NewClientConn.
type jsConn struct {
	opts   js.Value
	closed bool
}

func (c *jsConn) Read(b []byte) (int, error) {
	if c.closed {
		return 0, io.EOF
	}
	v, ok := awaitPromise(c.opts.Get("read").Invoke())
	if !ok {
		return 0, io.EOF
	}
	n := v.Get("byteLength").Int()
	if n == 0 {
		return 0, nil
	}
	if n > len(b) {
		n = len(b)
	}
	tmp := make([]byte, n)
	js.CopyBytesToGo(tmp, v)
	copy(b, tmp)
	return n, nil
}

func (c *jsConn) Write(b []byte) (int, error) {
	if c.closed {
		return 0, io.ErrClosedPipe
	}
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
	if cl := c.opts.Get("close"); cl.Truthy() {
		cl.Invoke()
	}
	return nil
}

func (c *jsConn) LocalAddr() net.Addr                { return jsAddr("local") }
func (c *jsConn) RemoteAddr() net.Addr               { return jsAddr("remote") }
func (c *jsConn) SetDeadline(t time.Time) error      { return nil }
func (c *jsConn) SetReadDeadline(t time.Time) error  { return nil }
func (c *jsConn) SetWriteDeadline(t time.Time) error { return nil }

type jsAddr string

func (a jsAddr) Network() string { return "js" }
func (a jsAddr) String() string  { return string(a) }

func promiseOf(fn func(resolve, reject js.Value)) js.Value {
	return js.Global().Get("Promise").New(js.FuncOf(func(this js.Value, args []js.Value) any {
		fn(args[0], args[1])
		return nil
	}))
}

func promiseReject(msg string) js.Value {
	return js.Global().Get("Promise").Call("reject", msg)
}
