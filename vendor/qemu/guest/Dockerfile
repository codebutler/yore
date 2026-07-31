# Minimal graphical-console Linux guest for the QEMU (wasm) Machines backend
# (#428-C). busybox userland + Linux v6.1, VGA text console with PS/2
# keyboard/mouse and virtio-blk/net/9p. Derived from ktock/qemu-wasm
# examples/x86_64/image with:
#   - CONFIG_INPUT_KEYBOARD/KEYBOARD_ATKBD/SERIO_LIBPS2 (+ PS/2 mouse) so the
#     VGA console accepts typing (the upstream example is serial-only)
#   - CONFIG_NET_9P/NET_9P_VIRTIO/9P_FS for future -virtfs mounts of pc's VFS
#   - /etc/inittab spawning shells on tty1 (VGA) and ttyS0
#
# Build (from vendor/qemu/):
#   docker build --output=type=local,dest=<outdir> guest/
# Produces bzImage + rootfs.bin.
ARG BUSYBOX_VERSION=1.36.1

FROM ubuntu:22.04 AS rootfs-dev
ARG BUSYBOX_VERSION
# Optional egress-proxy CA trust (see buildenv.Dockerfile) — no-op when the
# materialized proxy-ca.crt is empty (QEMU_BUILD_PROXY_CA unset). Needed so the
# wget (busybox.net) below trusts a TLS-intercepting sandbox proxy. The append
# runs AFTER apt installs ca-certificates: installing it triggers
# update-ca-certificates, which would otherwise regenerate the bundle and drop
# a pre-emptive append (a multi-cert bundle isn't handled as one .crt).
COPY proxy-ca.crt /proxy-ca.crt
RUN apt-get update && apt-get install -y gcc-x86-64-linux-gnu linux-libc-dev-amd64-cross git make gcc bzip2 wget e2fsprogs && \
    cat /proxy-ca.crt >> /etc/ssl/certs/ca-certificates.crt
ENV GIT_SSL_CAINFO=/etc/ssl/certs/ca-certificates.crt \
    CURL_CA_BUNDLE=/etc/ssl/certs/ca-certificates.crt \
    SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt
WORKDIR /work
RUN wget https://busybox.net/downloads/busybox-${BUSYBOX_VERSION}.tar.bz2
RUN bzip2 -d busybox-${BUSYBOX_VERSION}.tar.bz2
RUN tar xf busybox-${BUSYBOX_VERSION}.tar
WORKDIR /work/busybox-${BUSYBOX_VERSION}
RUN make CROSS_COMPILE=x86_64-linux-gnu- LDFLAGS=--static defconfig
RUN make CROSS_COMPILE=x86_64-linux-gnu- LDFLAGS=--static -j$(nproc)
RUN mkdir -p /rootfs/bin && mv busybox /rootfs/bin/busybox
RUN make LDFLAGS=--static defconfig
RUN make LDFLAGS=--static -j$(nproc)
RUN for i in $(./busybox --list) ; do ln -s busybox /rootfs/bin/$i ; done
RUN mkdir -p /rootfs/usr/share/udhcpc/ && cp ./examples/udhcp/simple.script /rootfs/usr/share/udhcpc/default.script
RUN mkdir -p /rootfs/proc /rootfs/sys /rootfs/mnt /rootfs/mnt/yore /rootfs/run /rootfs/tmp /rootfs/dev /rootfs/var /rootfs/var/run /rootfs/var/log /rootfs/etc && mknod /rootfs/dev/null c 1 3 && chmod 666 /rootfs/dev/null
# Standard qemu-guest-agent (Ubuntu's package — the exact binary a
# package-manager install would give), plus the shared libs it links. The
# host container IS the guest arch (x86_64), so ldd's closure is correct.
RUN apt-get update && apt-get install -y qemu-guest-agent && \
    mkdir -p /rootfs/usr/sbin && cp /usr/sbin/qemu-ga /rootfs/usr/sbin/ && \
    for so in $(ldd /usr/sbin/qemu-ga | grep -o '/[^ )]*'); do \
      mkdir -p "/rootfs$(dirname "$so")" && cp "$so" "/rootfs$so"; \
    done
# pcctl — the guest-side /Ctl client over virtio-vsock (pc #644). Statically
# linked so it needs no shared-lib closure of its own. Gives the guest
# `pcctl open calc` / `notify` / `clipget` / `clipset` against the host's
# vsock /Ctl listener, independent of the NIC/TCP path.
COPY ./pcctl.c /pcctl.c
RUN mkdir -p /rootfs/usr/bin && \
    x86_64-linux-gnu-gcc -static -O2 -Wall -o /rootfs/usr/bin/pcctl /pcctl.c
COPY ./rcS /rootfs/etc/init.d/
COPY ./inittab /rootfs/etc/inittab
RUN chmod 700 /rootfs/etc/init.d/rcS
# 20 MB image: busybox (~1 MB static) + qemu-ga with its glibc/glib closure +
# the static pcctl vsock client (#644).
RUN dd if=/dev/zero of=rootfs.bin bs=4M count=5
RUN mke2fs -d /rootfs rootfs.bin
RUN mkdir /out/ && mv rootfs.bin /out/

FROM ubuntu:22.04 AS kernel-dev
# Optional egress-proxy CA trust — no-op when proxy-ca.crt is empty. Needed so
# the `git clone` of the Linux tree below trusts a TLS-intercepting proxy.
# Appended after ca-certificates installs (see the rootfs-dev stage's note).
COPY proxy-ca.crt /proxy-ca.crt
RUN apt-get update && apt-get install -y gcc-x86-64-linux-gnu linux-libc-dev-amd64-cross git make gperf flex bison bc libelf-dev && \
    cat /proxy-ca.crt >> /etc/ssl/certs/ca-certificates.crt
ENV GIT_SSL_CAINFO=/etc/ssl/certs/ca-certificates.crt \
    CURL_CA_BUNDLE=/etc/ssl/certs/ca-certificates.crt \
    SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt
RUN mkdir /work-buildlinux
WORKDIR /work-buildlinux
RUN git clone -b v6.1 --depth 1 https://github.com/torvalds/linux
WORKDIR /work-buildlinux/linux
COPY ./linux_x86_config ./.config
# Settle any symbols our config flips left unresolved (input/9p additions).
RUN make ARCH=x86 CROSS_COMPILE=x86_64-linux-gnu- olddefconfig
RUN make ARCH=x86 CROSS_COMPILE=x86_64-linux-gnu- -j$(nproc) all && \
    mkdir /out && \
    mv /work-buildlinux/linux/arch/x86/boot/bzImage /out/bzImage && \
    make clean

FROM scratch
COPY --from=rootfs-dev /out/rootfs.bin /
COPY --from=kernel-dev /out/bzImage /
