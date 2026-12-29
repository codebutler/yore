#!/bin/bash
# Makes a UTM machine of the guest disk, for a GPU: UTM's QEMU gives the guest
# OpenGL (virtio-gpu-gl), which Homebrew's has no display for.
#   build-utm.sh [Yore.utm]   default: beside the guest disk's folder
# The disk is copied (an APFS clone), so power the guest off first. Needs UTM 5
# (https://mac.getutm.app). Then:
#   open "<the machine>"      and press the play button
#   ssh -p 2224 yore@127.0.0.1 (password: yore); $YORE_UTM_SSH_PORT, another
# The desktop starts at WIDTH x HEIGHT (1440 x 900) and follows the window's size
# (spice-vdagent in the guest). It is drawn with SCALE (2) pixels to each of its
# own, as a Retina display has, and shown one to one. SCALE=1
# asks a quarter as much of the GPU and blurs the text on such a display.
set -euo pipefail
vm="${YORE_LINUX_VM:-$HOME/Library/Caches/Yore Native/linux/vm}"
out="${1:-$(dirname "$vm")/Yore.utm}"
[ -f "$vm/root.img" ] || { echo "No guest disk: run scripts/native/linux/build-image.sh" >&2; exit 1; }
[ ! -e "$out" ] || { echo "$out is already there: move it away first" >&2; exit 1; }
if lsof -t "$vm/root.img" >/dev/null 2>&1; then
  echo "The guest is running from $vm/root.img: power it off first" >&2
  exit 1
fi
made="$out.part"
mkdir -p "$made/Data"
for file in root.img Image yore-initramfs.img; do cp -c "$vm/$file" "$made/Data/$file"; done
OUT="$made/config.plist" python3 - <<'PY'
import os, plistlib, random, uuid

env = os.environ.get
scale = int(env("SCALE", "2"))
width, height = int(env("WIDTH", "1440")) * scale, int(env("HEIGHT", "900")) * scale

def drive(name, kind, interface):
    return {"Identifier": str(uuid.uuid4()).upper(), "ImageName": name, "ImageType": kind,
            "Interface": interface, "InterfaceVersion": 1, "ReadOnly": False}

config = {
    "Backend": "QEMU",
    "ConfigurationVersion": 4,
    "Information": {"Name": "Yore", "Icon": "linux", "IconCustom": False,
                    "UUID": str(uuid.uuid4()).upper()},
    "System": {"Architecture": "aarch64", "Target": "virt", "CPU": "default",
               "CPUFlagsAdd": [], "CPUFlagsRemove": [], "CPUCount": int(env("CPUS", "4")),
               "ForceMulticore": False, "MemorySize": int(env("MEMORY_MB", "4096")),
               "JITCacheSize": 0},
    "QEMU": {"DebugLog": True, "UEFIBoot": False, "RNGDevice": True, "BalloonDevice": False,
             "TPMDevice": False, "Hypervisor": True, "RTCLocalTime": False,
             "PS2Controller": False,
             "AdditionalArguments": [
                 '-append "root=/dev/vda rw console=ttyAMA0 console=tty0 vt.default_utf8=1 '
                 f'quiet loglevel=3 yore.scale={scale}"',
                 f"-global virtio-gpu-device.xres={width}",
                 f"-global virtio-gpu-device.yres={height}",
                 # The agent would place the pointer by Xwayland's size, not the
                 # screen's: the tablet keeps it.
                 "-spice agent-mouse=off"]},
    "Input": {"UsbBusSupport": "3.0", "UsbSharing": False, "MaximumUsbShare": 3},
    "Sharing": {"DirectoryShareMode": "None", "DirectoryShareReadOnly": False,
                "ClipboardSharing": False},
    "Display": [{"Hardware": "virtio-gpu-gl-pci", "DynamicResolution": True,
                 "NativeResolution": scale > 1, "UpscalingFilter": "Linear",
                 "DownscalingFilter": "Linear"}],
    "Drive": [drive("root.img", "Disk", "VirtIO"), drive("Image", "LinuxKernel", "None"),
              drive("yore-initramfs.img", "LinuxInitrd", "None")],
    "Network": [{"Mode": "Emulated", "Hardware": "virtio-net-pci", "IsolateFromHost": False,
                 "MacAddress": "52:54:00:" + ":".join(f"{random.randrange(256):02X}" for _ in range(3)),
                 "PortForward": [{"Protocol": "TCP", "HostAddress": "127.0.0.1",
                                  "HostPort": int(env("YORE_UTM_SSH_PORT", "2224")),
                                  "GuestPort": 22}]}],
    "Serial": [],
    "Sound": [{"Hardware": "intel-hda"}],
}
with open(os.environ["OUT"], "wb") as file:
    plistlib.dump(config, file)
PY
mv "$made" "$out"
echo "$out"
