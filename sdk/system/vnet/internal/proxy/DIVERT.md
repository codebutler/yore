# YoreNet proxy delivery

Proxy ports are ordinary wildcard TCP listeners on the shared tcpip.js/lwIP
stack. Packets addressed to the local Yore identity `/128` arrive through the
YoreNet TUN; packets addressed to a LAN gateway arrive through the bridge.
Both reach the same listener and carry their real local endpoint metadata.

No proxy code selects an interface or diverts a flow. The generic lwIP route
table selects the YoreNet `/48`, keyed-LAN `/20`, connected LAN routes, or an
optional Wisp `/0` route before TCP dispatch occurs.
