# TCP/IP control panel — virtual network enabled by default

**Shows:** Settings ▸ TCP/IP, General tab, on a fresh profile with no prior
`localStorage` state. Before: "Enable virtual network" unchecked, status bar
reads "Virtual network disabled". After: checkbox checked by default, status
bar reads "Gateway 10.0.2.1 — 0 ports, 0 leases".
**Area:** js/vnet/index.js, js/main.js, js/apps/settings-network/
**Used in:** PR TBD
**Captured:** 2026-07-08

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img src="./tcpip-before.png" alt="TCP/IP panel with virtual network disabled by default" width="380"></td>
<td><img src="./tcpip-after.png" alt="TCP/IP panel with virtual network enabled by default" width="380"></td>
</tr>
</table>
