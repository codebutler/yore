# Minimal graphical-console Linux guest for the QEMU (wasm) Machines backend's
# aarch64/riscv64 `-M virt` targets (#640). busybox userland + mainline Linux
# v6.1 with a virtio-gpu framebuffer console (fbcon on tty1) and virtio
# keyboard/mouse/blk/net/9p — the virt-machine equivalent of ../guest/ (which
# is x86-specific: VGA text console + PS/2). No qemu-guest-agent here: the
# build host is x86_64, so the Ubuntu package's binary + ldd closure trick
# can't produce an arm64/riscv64 rootfs; Power Off falls back to the
# non-agent path.
#
# Build (from vendor/qemu/):
#   docker build --build-arg GUEST_ARCH=aarch64 --output=type=local,dest=<out> guest-virt/
#   docker build --build-arg GUEST_ARCH=riscv64 --output=type=local,dest=<out> guest-virt/
# Produces Image.gz (aarch64) or Image (riscv64) + rootfs.bin.
ARG BUSYBOX_VERSION=1.36.1
# aarch64 | riscv64
ARG GUEST_ARCH=aarch64

FROM ubuntu:22.04 AS rootfs-dev
ARG BUSYBOX_VERSION
ARG GUEST_ARCH
RUN apt-get update && apt-get install -y \
    gcc-aarch64-linux-gnu linux-libc-dev-arm64-cross \
    gcc-riscv64-linux-gnu linux-libc-dev-riscv64-cross \
    git make gcc bzip2 wget e2fsprogs
WORKDIR /work
RUN wget https://busybox.net/downloads/busybox-${BUSYBOX_VERSION}.tar.bz2
RUN bzip2 -d busybox-${BUSYBOX_VERSION}.tar.bz2
RUN tar xf busybox-${BUSYBOX_VERSION}.tar
WORKDIR /work/busybox-${BUSYBOX_VERSION}
RUN CROSS="${GUEST_ARCH}-linux-gnu-" && \
    make CROSS_COMPILE="$CROSS" LDFLAGS=--static defconfig && \
    make CROSS_COMPILE="$CROSS" LDFLAGS=--static -j$(nproc) && \
    mkdir -p /rootfs/bin && mv busybox /rootfs/bin/busybox
# A native busybox of the same version enumerates the applet list for the
# symlink farm (the cross binary can't run on the build host).
RUN make LDFLAGS=--static defconfig && make LDFLAGS=--static -j$(nproc)
RUN for i in $(./busybox --list) ; do ln -s busybox /rootfs/bin/$i ; done
RUN mkdir -p /rootfs/usr/share/udhcpc/ && cp ./examples/udhcp/simple.script /rootfs/usr/share/udhcpc/default.script
RUN mkdir -p /rootfs/proc /rootfs/sys /rootfs/mnt /rootfs/mnt/yore /rootfs/run /rootfs/tmp /rootfs/dev /rootfs/var /rootfs/var/run /rootfs/var/log /rootfs/etc && mknod /rootfs/dev/null c 1 3 && chmod 666 /rootfs/dev/null
COPY ./rcS /rootfs/etc/init.d/
COPY ./inittab /rootfs/etc/inittab
RUN chmod 700 /rootfs/etc/init.d/rcS
# 8 MB image: static busybox + the symlink farm (no qemu-ga glibc closure).
RUN dd if=/dev/zero of=rootfs.bin bs=4M count=2
RUN mke2fs -d /rootfs rootfs.bin
RUN mkdir /out/ && mv rootfs.bin /out/

FROM ubuntu:22.04 AS kernel-dev
ARG GUEST_ARCH
RUN apt-get update && apt-get install -y \
    gcc-aarch64-linux-gnu gcc-riscv64-linux-gnu \
    git make gperf flex bison bc libelf-dev libssl-dev
RUN mkdir /work-buildlinux
WORKDIR /work-buildlinux
RUN git clone -b v6.1 --depth 1 https://github.com/torvalds/linux
WORKDIR /work-buildlinux/linux
COPY ./virt-guest.config ./kernel/configs/virt-guest.config
# defconfig per arch, then force the virt-guest devices built-in (no modules
# in this initramfs-less busybox guest) — virtio gpu/input/blk/net, fbcon,
# ext2/4, 9p. olddefconfig settles the dependency closure.
RUN KARCH=$([ "$GUEST_ARCH" = "aarch64" ] && echo arm64 || echo riscv) && \
    CROSS="${GUEST_ARCH}-linux-gnu-" && \
    make ARCH=$KARCH CROSS_COMPILE=$CROSS defconfig virt-guest.config && \
    make ARCH=$KARCH CROSS_COMPILE=$CROSS olddefconfig && \
    make ARCH=$KARCH CROSS_COMPILE=$CROSS -j$(nproc) Image && \
    mkdir /out && \
    if [ "$GUEST_ARCH" = "aarch64" ]; then \
      gzip -9 -n -c arch/arm64/boot/Image > /out/Image.gz; \
    else \
      cp arch/riscv/boot/Image /out/Image; \
    fi && \
    make ARCH=$KARCH clean

FROM scratch
COPY --from=rootfs-dev /out/rootfs.bin /
COPY --from=kernel-dev /out/ /
