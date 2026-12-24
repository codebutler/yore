#!/bin/bash
# Runs a command in the guest of run-vm.sh, or opens a shell there:
#   vm-ssh.sh [command …]
#   vm-ssh.sh --sync      installs the build container's staged tree in it
# The key is the guest disk's own (build-image.sh); none of yours is used.
set -euo pipefail
vm="${YORE_LINUX_VM:-$HOME/Library/Caches/Yore Native/linux/vm}"
guest=(ssh -F /dev/null -p "${YORE_LINUX_SSH_PORT:-2222}" -i "$vm/ssh-key" -o IdentitiesOnly=yes -o IdentityAgent=none
  -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=8 yore@127.0.0.1)
if [ "${1:-}" = --sync ]; then
  docker run --rm -v "${YORE_LINUX_VOLUME:-yore-linux-build}":/b:ro yore-linux-build:latest \
    tar -C /b/stage --owner=0 --group=0 -cf - . | "${guest[@]}" 'set -e
      # What an earlier build installed and this one does not.
      sudo rm -rf /usr/lib/yore/apps /usr/lib/yore/assets
      sudo find /usr/share/applications -name "computer.yore.*" -delete
      sudo find /usr/bin -maxdepth 1 -name "yore-*" -delete
      sudo tar -C / --keep-directory-symlink -xf -
      sudo update-desktop-database -q; sudo update-mime-database /usr/share/mime
      ! command -v gtk-update-icon-cache >/dev/null || sudo gtk-update-icon-cache -qf /usr/share/icons/hicolor'
else
  exec "${guest[@]}" "$@"
fi
