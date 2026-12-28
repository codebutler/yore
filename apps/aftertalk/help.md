# AfterTalk

AfterTalk connects Yore to Classic Mac computers over **AppleTalk (EtherTalk Phase 2)** and **AFP-over-TCP (DSI)** on Yore's virtual network.

## Chooser & Browsing

- Click **Scan Network** (or press `⌘R` / `Ctrl+R`) to discover AppleShare file servers (`AFPServer`), workstations, and printers on the virtual LAN.
- Click **Connect to Server…** (or press `⌘K` / `Ctrl+K`) to connect by AppleTalk name (`Quadra 650`), AppleTalk address (`65280.129`), or AFP-over-TCP/DSI (`10.0.2.15:548`).
- Select a server to see its AFP volumes, browse folders, upload or download files, and create or delete items.

## Mounting AFP Volumes in YoreFS

- Click **Mount** beside any volume to attach it to YoreFS under `/Volumes/<VolumeName>`.
- Mounted volumes appear in Filer's sidebar and are usable from Text, Brush, Amp, and Terminal (`ls /Volumes/...`, `cp`, `cat`).
- Click **Open in Filer** to browse the mounted volume in Filer, or click **Eject** to disconnect cleanly.

## Sharing Folders to Classic Macs

- Open **File Sharing** in the sidebar to enable AppleShare and share YoreFS folders with Classic Mac virtual machines running in Machines.
- Connected Macs appear in real time with their AppleTalk address.

## Terminal CLI (`aft`)

You can also use `aft` in Yore Terminal:

```sh
aft status
aft talk discover
aft talk probe "Quadra 650"
aft afp volumes "Quadra 650"
aft afp mount "Quadra 650" "Macintosh HD"
ls "/Volumes/Macintosh HD"
aft afp umount "/Volumes/Macintosh HD"
```
