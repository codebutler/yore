#!/bin/bash
# Boots the guest disk in QEMU with a window (macOS arm64, HVF).
#   run-vm.sh             opens a window
#   run-vm.sh --headless  no window: drive it through QMP ($YORE_LINUX_QMP)
# The desktop is WIDTH x HEIGHT (1440 x 900) however large the window is, which
# scales it; FOLLOW=1 has the desktop take the window's own size instead.
# SCALE=2 draws two pixels to each of the desktop's, for sharp text on a Retina
# display: four times the work, which the processor does here.
# A second VM needs a disk of its own (two on one disk destroy it): copy the
# folder with `cp -Rc`, and set YORE_LINUX_VM, YORE_LINUX_QMP and
# YORE_LINUX_SSH_PORT for this and the other scripts.
# The disk file only grows as the guest writes; `sudo fstrim /` in the guest
# gives back what was deleted there.
# Log in over SSH with: ssh -p 2222 yore@127.0.0.1 (password: yore)
set -euo pipefail
vm="${YORE_LINUX_VM:-$HOME/Library/Caches/Yore Native/linux/vm}"
display=(-display cocoa,zoom-to-fit=on)
[ "${1:-}" = --headless ] && display=(-display none)
[ -f "$vm/root.img" ] || { echo "No guest disk: run scripts/native/linux/build-image.sh" >&2; exit 1; }
# A socket path must fit in 104 bytes.
qmp="${YORE_LINUX_QMP:-/tmp/yore-linux-vm.qmp}"
scale="${SCALE:-1}"
width=$((${WIDTH:-1440} * scale)) height=$((${HEIGHT:-900} * scale))
video=""
[ -z "${SCALE:-}" ] || video=" yore.scale=$scale"
if [ -z "${FOLLOW:-}" ]; then
  for output in $(seq "${OUTPUTS:-1}"); do
    video="$video video=Virtual-$output:${width}x$height"
  done
fi
exec qemu-system-aarch64 -name Yore -M virt,highmem=on -accel hvf -cpu host \
  -smp "${CPUS:-4}" -m "${MEMORY:-4G}" \
  -kernel "$vm/Image" -initrd "$vm/yore-initramfs.img" \
  -append "root=/dev/vda rw console=ttyAMA0 console=tty0 vt.default_utf8=1 quiet loglevel=3$video" \
  -drive "file=$vm/root.img,if=virtio,format=raw,cache=writeback,discard=unmap" \
  -device "virtio-gpu-pci,id=gpu,xres=$width,yres=$height,max_outputs=${OUTPUTS:-1}" \
  -device virtio-keyboard-pci -device virtio-tablet-pci -device virtio-rng-pci \
  -nic user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:${YORE_LINUX_SSH_PORT:-2222}-:22 \
  -device qemu-xhci \
  -serial "file:$vm/serial.log" -qmp "unix:$qmp,server=on,wait=off" "${display[@]}"
