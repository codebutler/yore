# Builds a minimal headless-GUI Linux guest rootfs that runs Xvfb + the stock
# SPICE guest agents, for verifying the qemu-wasm backend's guest->browser
# clipboard path (#641, item 4). NOT a committed vendored artifact — built on
# demand by build.sh and consumed by scripts/e2e/qemu-clipboard.mjs. Reuses the
# committed vendor/qemu/bzImage kernel (this rootfs only adds userland).
#
# The whole dpkg-installed userland is copied wholesale rather than ldd-copied
# a-la the busybox guest: spice-vdagent links GTK+3, whose runtime pulls
# dlopen'd loaders / GSettings schemas / fonts that ldd can't see, so letting
# apt resolve the closure and packing the real tree is the robust path.
FROM ubuntu:22.04 AS rootfs
# apt-over-https CA for the sandbox egress proxy (a harmless empty file elsewhere).
COPY ca-bundle.crt /ccr-ca.crt
RUN echo 'Acquire::https::CAInfo "/ccr-ca.crt";' > /etc/apt/apt.conf.d/99ccr \
 && sed -i 's|http://archive|https://archive|g; s|http://security|https://security|g' /etc/apt/sources.list \
 && apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      spice-vdagent xvfb xclip xauth xfonts-base busybox-static e2fsprogs \
 && rm -rf /var/lib/apt/lists/*

# Assemble the guest tree under /guest from the resolved userland.
RUN mkdir -p /guest \
 && cp -a /bin /sbin /lib /lib64 /usr /etc /var /guest/ \
 && mkdir -p /guest/proc /guest/sys /guest/dev /guest/tmp /guest/run /guest/mnt \
             /guest/root /guest/dev/virtio-ports /guest/run/spice-vdagentd /guest/var/log \
 && mknod -m 600 /guest/dev/console c 5 1 \
 && mknod -m 666 /guest/dev/null c 1 3 \
 && rm -rf /guest/usr/share/doc /guest/usr/share/man /guest/usr/share/locale \
           /guest/usr/share/info /guest/var/cache/* /guest/var/log/* \
           /guest/var/lib/apt /guest/usr/share/icons/*/1024x1024
COPY init /guest/init
RUN chmod 755 /guest/init

# Pack an ext4 image sized to the contents plus slack (the ext4 driver in the
# committed kernel mounts it as root=/dev/vda).
RUN SZ=$(du -sm /guest | cut -f1) \
 && SZ=$((SZ + 160)) \
 && dd if=/dev/zero of=/rootfs-clip.bin bs=1M count="$SZ" status=none \
 && mke2fs -q -t ext4 -d /guest -F /rootfs-clip.bin \
 && ls -l /rootfs-clip.bin

FROM scratch
COPY --from=rootfs /rootfs-clip.bin /
