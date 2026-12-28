# AfterTalk

AfterTalk is the full **AppleTalk (EtherTalk Phase 2)** and **AFP-over-TCP (DSI)** networking suite running natively on Yore's virtual network (`vnet`).

## AfterTalk GUI

- **Chooser & Discovery**: Discover Classic Mac AFP servers, workstations, and printers on Yore's virtual LAN in real time, or connect by AppleTalk address (`65280.129`) or AFP-over-TCP (`10.0.2.15:548`).
- **File Sharing & Browsing**: Browse remote AFP volumes, transfer files with Classic Macs running in **Machines**, inspect Mac Finder metadata and resource forks, and use built-in AppleTalk tools.
- **Appearance**: Automatically follows Yore's Light and Dark mode.

## Mounting AFP Volumes in YoreFS

- Mount any AFP volume directly into YoreFS under `/Volumes/<VolumeName>` from the AfterTalk GUI or with `aft afp mount`.
- Mounted volumes appear in **Filer** and work across **Text**, **Brush**, **Amp**, and **Terminal** (`ls /Volumes/...`, `cp`, `cat`).
- Eject mounted volumes from Filer, AfterTalk, or `aft afp umount`.

## Terminal CLI (`aft`)

Use `aft` in Yore Terminal to inspect the virtual AppleTalk LAN, transfer files, or mount AFP shares:

```sh
aft status
aft talk discover
aft talk probe "Quadra 650"
aft afp volumes "Quadra 650"
aft afp mount "Quadra 650" "Macintosh HD"
ls "/Volumes/Macintosh HD"
aft afp umount "/Volumes/Macintosh HD"
```
