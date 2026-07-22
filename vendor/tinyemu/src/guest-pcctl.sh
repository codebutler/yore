#!/bin/sh
# pcctl — drive the pc desktop from a TinyEMU guest over the vnet TCP /Ctl
# listener on the gateway, port 1024 (issue #727). TinyEMU's 2018 kernel has no
# virtio-vsock, so unlike the qemu/v86 guests this uses the plain-TCP transport
# over the guest NIC — the /Ctl protocol is transport-neutral
# (js/guest-ctl/protocol.ts), and the gateway's TCP listener is already up for
# every LAN guest. Native busybox: ip + awk + printf + wc + nc + sed only.
#
#   pcctl open   <app-id | /path>   launch a pc app or open a file
#   pcctl notify <text>             post a desktop toast
#   pcctl clipset <text>            set the desktop clipboard   (guest → desktop)
#   pcctl clipget                   print the desktop clipboard (desktop → guest)
#
# Wire framing (length-prefixed request/response):
#   request : "<VERB> <byteLen>\n<payload>"
#   response: "<OK|ERR> <byteLen>\n<payload>"
# The /Ctl connection is long-lived + pipelined, so the server keeps it open
# after replying; `nc -w2` closes 2s after the reply lands (one verb per call).

gw=$(ip route 2>/dev/null | awk '/^default/ { print $3; exit }')
[ -n "$gw" ] || gw=10.0.2.1

cmd=$1
shift 2>/dev/null
payload="$*"
case "$cmd" in
  open) verb=OPEN ;;
  notify) verb=NOTIFY ;;
  clipset) verb=CLIPSET ;;
  clipget)
    verb=CLIPGET
    payload=
    ;;
  *)
    echo "usage: pcctl <open|notify|clipset|clipget> [arg]" >&2
    exit 2
    ;;
esac

len=$(printf %s "$payload" | wc -c)
# The /Ctl connection is long-lived + pipelined, so the server keeps it open
# after replying and busybox `nc -w` won't close on an idle read — bound it with
# `timeout` so one verb per call returns promptly once the reply lands.
reply=$(printf '%s %s\n%s' "$verb" "$len" "$payload" | timeout -t 3 nc "$gw" 1024)

# "<OK|ERR> <len>\n<payload>" — for clipget, print just the payload body.
case "$verb" in
  CLIPGET) printf '%s' "$reply" | sed '1d' ;;
esac
