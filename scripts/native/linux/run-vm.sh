#!/bin/bash
# Boots the guest disk in QEMU with a window (macOS arm64, HVF).
#   run-vm.sh             opens a window
#   run-vm.sh --headless  no window: drive it through QMP ($YORE_LINUX_QMP)
# Log in over SSH with: ssh -p 2222 yore@127.0.0.1 (password: yore)
set -euo pipefail
vm="${YORE_LINUX_VM:-$HOME/Library/Caches/Yore Native/linux/vm}"
display=(-display cocoa,zoom-to-fit=on)
[ "${1:-}" = --headless ] && display=(-display none)
[ -f "$vm/root.img" ] || { echo "No guest disk: run scripts/native/linux/build-image.sh" >&2; exit 1; }
# A socket path must fit in 104 bytes.
qmp="${YORE_LINUX_QMP:-/tmp/yore-linux-vm.qmp}"
exec qemu-system-aarch64 -name Yore -M virt,highmem=on -accel hvf -cpu host \
  -smp "${CPUS:-4}" -m "${MEMORY:-4G}" \
  -kernel "$vm/Image" -initrd "$vm/yore-initramfs.img" \
  -append "root=/dev/vda rw console=ttyAMA0 console=tty0 vt.default_utf8=1 quiet loglevel=3" \
  -drive "file=$vm/root.img,if=virtio,format=raw,cache=writeback" \
  -device "virtio-gpu-pci,id=gpu,xres=${WIDTH:-1440},yres=${HEIGHT:-900},max_outputs=${OUTPUTS:-1}" \
  -device virtio-keyboard-pci -device virtio-tablet-pci -device virtio-rng-pci \
  -nic user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:2222-:22 \
  -device qemu-xhci \
  -serial "file:$vm/serial.log" -qmp "unix:$qmp,server=on,wait=off" "${display[@]}"
