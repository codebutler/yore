// v86-catalog.js — the full v86 OS gallery (118 guests), generated from
// the v86 website's own profile list. Disk images stream from the v86 CDN
// `i.copy.sh` (sends Access-Control-Allow-Origin: *). Its Referer hotlink-guard
// is bypassed by the global <meta name="referrer" content="no-referrer"> in
// index.html, so these load under COEP require-corp. `config` is the v86-native
// options blob (memory_size, fda/cdrom/hda/state/filesystem/…), consumed only by
// v86.js, which spreads it into new V86({...}). The remote-content exception
// (documented; modeled on js/apps/wasm4/). Regenerate, do not hand-edit.
import type { Profile } from "./backend-types.ts";

export const V86_PROFILES: Profile[] = [
  {
    id: "86dos",
    name: "86-DOS",
    description: "www.os2museum.com/wp/pc-86-dos",
    icon: "px-dosbox",
    config: {
      fda: {
        url: "https://i.copy.sh/pc86dos.img",
        size: 163840,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "9front-boot",
    name: "9front",
    description: "9front.org",
    icon: "px-monitor",
    config: {
      memory_size: 134217728,
      hda: {
        url: "https://i.copy.sh/9front-10931.386/.iso",
        size: 489453568,
        async: true,
        fixed_chunk_size: 1048576,
        use_parts: true,
      },
      acpi: true,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "9legacy",
    name: "9legacy",
    description: "www.9legacy.org",
    icon: "px-monitor",
    config: {
      memory_size: 536870912,
      hda: {
        url: "https://i.copy.sh/9legacy.img",
        async: false,
        size: 16000000,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "android",
    name: "Android",
    description: "x86 guest in v86",
    icon: "px-monitor",
    config: {
      memory_size: 536870912,
      cdrom: {
        url: "https://i.copy.sh/android-x86-1.6-r2/.iso",
        size: 54661120,
        async: true,
        fixed_chunk_size: 1048576,
        use_parts: true,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "android4",
    name: "Android 4",
    description: "x86 guest in v86",
    icon: "px-monitor",
    config: {
      memory_size: 536870912,
      cdrom: {
        url: "https://i.copy.sh/android_x86_nonsse3_4.4r1_20140904/.iso",
        size: 247463936,
        async: true,
        fixed_chunk_size: 1048576,
        use_parts: true,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "archhurd",
    name: "Arch Hurd",
    description: "archhurd.org",
    icon: "px-linux",
    config: {
      hda: {
        url: "https://i.copy.sh/archhurd-2018.09.28/.img.zst",
        size: 4294967296,
        async: true,
        fixed_chunk_size: 1048576,
        use_parts: true,
      },
      memory_size: 536870912,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "archlinux-boot",
    name: "Arch Linux",
    description: "x86 guest in v86",
    icon: "px-linux",
    config: {
      memory_size: 536870912,
      vga_memory_size: 8388608,
      filesystem: {
        baseurl: "https://i.copy.sh/arch/",
        basefs: {
          url: "https://i.copy.sh/fs.json",
        },
      },
      cmdline:
        "rw apm=off vga=0x344 video=vesafb:ypan,vremap:8 root=host9p rootfstype=9p rootflags=trans=virtio,cache=loose mitigations=off audit=0 init_on_free=on tsc=reliable random.trust_cpu=on nowatchdog init=/usr/bin/init-openrc net.ifnames=0 biosdevname=0",
      bzimage_initrd_from_filesystem: true,
      net_device_type: "virtio",
      // pc-specific (#643): Arch roots on its own internal 9p fs (tag host9p,
      // above), so YoreFS is exposed as a SECOND virtio-9p device with a
      // distinct mount tag. In the guest: `mount -t 9p -o trans=virtio yorevfs
      // /mnt/yore`. Needs our patched libv86 (multiple virtio-9p devices).
      pc_vfs_9p_extra: { mount_tag: "yorevfs" },
    },
  },
  {
    id: "aros-broadway",
    name: "AROS Broadway",
    description: "web.archive.org/web/20231109224346/http://www.aros-broadway.de",
    icon: "px-monitor",
    config: {
      memory_size: 536870912,
      cdrom: {
        url: "https://i.copy.sh/broadway10/.iso",
        size: 742051840,
        async: true,
        fixed_chunk_size: 524288,
        use_parts: true,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "asuro",
    name: "Asuro",
    description: "asuro.xyz",
    icon: "px-monitor",
    config: {
      cdrom: {
        url: "https://i.copy.sh/asuro.iso",
        size: 5361664,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "basiclinux",
    name: "BasicLinux",
    description: "x86 guest in v86",
    icon: "px-linux",
    config: {
      hda: {
        url: "https://i.copy.sh/bl3-5.img",
        size: 104857600,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "beos",
    name: "BeOS 5",
    description: "x86 guest in v86",
    icon: "px-monitor",
    config: {
      memory_size: 536870912,
      hda: {
        url: "https://i.copy.sh/beos5/.img",
        size: 536870912,
        async: true,
        fixed_chunk_size: 1048576,
        use_parts: true,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "bleskos",
    name: "BleskOS",
    description: "github.com/VendelinSlezak/BleskOS",
    icon: "px-monitor",
    config: {
      cdrom: {
        url: "https://i.copy.sh/bleskos_2024u32.iso",
        size: 1835008,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "bluejay",
    name: "Blue Jay",
    description: "archiveos.org/blue-jay",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/bj050.img",
        size: 1474560,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "boneos",
    name: "BoneOS",
    description: "amanuel.io/projects/BoneOS",
    icon: "px-monitor",
    config: {
      cdrom: {
        url: "https://i.copy.sh/BoneOS.iso",
        size: 11429888,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "bootbasic",
    name: "bootBASIC",
    description: "github.com/nanochess/bootBASIC",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/bootbasic.img",
        size: 512,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "bootchess",
    name: "BootChess",
    description: "www.pouet.net/prod.php?which=64962",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/bootchess.img",
        size: 1474560,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "bootlogo",
    name: "bootLogo",
    description: "github.com/nanochess/bootLogo",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/bootlogo.img",
        size: 512,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "bootos",
    name: "bootOS",
    description: "github.com/nanochess/bootOS",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/bootos-all.img",
        size: 368640,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "bootrogue",
    name: "bootRogue",
    description: "github.com/nanochess/bootRogue",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/bootrogue.img",
        size: 512,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "bsdos-boot",
    name: "BSD/OS",
    description: "en.wikipedia.org/wiki/BSD/OS",
    icon: "px-linux",
    config: {
      memory_size: 134217728,
      hda: {
        url: "https://i.copy.sh/bsdos43/.img.zst",
        size: 1073741824,
        async: true,
        fixed_chunk_size: 1048576,
        use_parts: true,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "buildroot",
    name: "Buildroot Linux",
    description: "x86 guest in v86",
    icon: "px-linux",
    config: {
      bzimage: {
        url: "https://i.copy.sh/buildroot-bzimage.bin",
        size: 5166352,
        async: false,
      },
      // YoreFS as a virtio-9p device (#428-B) instead of the vestigial empty
      // fs9p share this profile used to carry (it roots from the bzimage's
      // embedded initramfs, so the internal fs9p served nothing). In-guest:
      //   mount -t 9p -o trans=virtio,version=9p2000.L host9p /mnt/yore
      pc_vfs_9p: true,
      // pc-specific (#642): expose a named org.qemu.guest_agent.0 virtio-serial
      // port so a guest running stock qemu-ga binds its canonical channel with
      // no UART bridging. isa-serial COM2 stays the fallback. Needs our patched
      // libv86 (configurable virtio-console port names).
      virtio_serial: true,
      cmdline: "tsc=reliable mitigations=off random.trust_cpu=on",
      mouse_disabled_default: true,
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "buildroot6",
    name: "Buildroot Linux 6.8",
    description: "x86 guest in v86",
    icon: "px-linux",
    config: {
      bzimage: {
        url: "https://i.copy.sh/buildroot-bzimage68.bin",
        size: 10068480,
        async: false,
      },
      pc_vfs_9p: true, // pc VFS over virtio-9p (#428-B) — see buildroot above
      virtio_serial: true, // named org.qemu.guest_agent.0 port (#642) — see buildroot
      // /Ctl over virtio-vsock (#708): this kernel carries CONFIG_VIRTIO_VSOCKETS,
      // so the guest can drive the desktop with NO NIC in the path.
      ctlVsock: true,
      cmdline: "tsc=reliable mitigations=off random.trust_cpu=on",
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "catk",
    name: "CatK",
    description: "catk.neocities.org",
    icon: "px-monitor",
    config: {
      cdrom: {
        url: "https://i.copy.sh/catkernel.iso",
        size: 11968512,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "chimaeraos",
    name: "Chimaera OS",
    description: "chimaeraos.org",
    icon: "px-monitor",
    config: {
      hda: {
        url: "https://i.copy.sh/chimaeraos.img",
        size: 34120704,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "chip4504",
    name: "Chip4504",
    description: "github.com/RelativisticMechanic/chip4504",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/chip4504.img",
        size: 1474560,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "chokanji4",
    name: "Chokanji 4",
    description: "archive.org/details/brightv4000",
    icon: "px-monitor",
    config: {
      hda: {
        url: "https://i.copy.sh/chokanji4/.img.zst",
        size: 10737418240,
        async: true,
        fixed_chunk_size: 262144,
        use_parts: true,
      },
      memory_size: 536870912,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "crazierl",
    name: "Crazierl",
    description: "x86 guest in v86",
    icon: "px-monitor",
    config: {
      multiboot: {
        url: "https://i.copy.sh/crazierl-elf-2026.img",
        size: 919492,
        async: false,
      },
      initrd: {
        url: "https://i.copy.sh/crazierl-initrd-2026.img",
        size: 20960021,
        async: false,
      },
      acpi: true,
      net_device_type: "virtio",
      cmdline: "kernel /libexec/ld-elf32.so.1",
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "curios",
    name: "CuriOS",
    description: "github.com/h5n1xp/CuriOS",
    icon: "px-monitor",
    config: {
      hda: {
        url: "https://i.copy.sh/curios.img",
        size: 83886080,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "dsl",
    name: "Damn Small Linux",
    description: "www.damnsmalllinux.org",
    icon: "px-linux",
    config: {
      memory_size: 268435456,
      cdrom: {
        url: "https://i.copy.sh/dsl-4.11.rc2.iso",
        size: 52824064,
        async: false,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "dancy",
    name: "Dancy",
    description: "github.com/Tiihala/Dancy",
    icon: "px-monitor",
    config: {
      cdrom: {
        url: "https://i.copy.sh/dancy.iso",
        size: 10485760,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "dino",
    name: "dino",
    description: "github.com/franeklubi/dino",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/bootdino.img",
        size: 512,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "doof",
    name: "Doom On One Floppy",
    description: "github.com/fragglet/squashware",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/doof-1440.img",
        size: 1474560,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "duskos",
    name: "Dusk OS",
    description: "duskos.org",
    icon: "px-monitor",
    config: {
      hda: {
        url: "https://i.copy.sh/duskos.img",
        async: false,
        size: 8388608,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "elks",
    name: "ELKS",
    description: "github.com/ghaerr/elks",
    icon: "px-linux",
    config: {
      hda: {
        url: "https://i.copy.sh/elks-hd32-fat.img",
        size: 32514048,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "ibm-exploring",
    name: "Exploring The IBM Personal Computer",
    description: "x86 guest in v86",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/ibm-exploring.img",
        size: 368640,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "fiwix",
    name: "FiwixOS",
    description: "www.fiwix.org",
    icon: "px-monitor",
    config: {
      memory_size: 268435456,
      hda: {
        url: "https://i.copy.sh/FiwixOS-3.4-i386/.img",
        size: 1073741824,
        async: true,
        fixed_chunk_size: 1048576,
        use_parts: true,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "floppybird",
    name: "Floppy Bird",
    description: "mihail.co/floppybird",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/floppybird.img",
        size: 1474560,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "forthos",
    name: "ForthOS",
    description: "sources.vsta.org/forthos",
    icon: "px-monitor",
    config: {
      hda: {
        url: "https://i.copy.sh/forthos20.img.zst",
        size: 95420416,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "freebsd-boot",
    name: "FreeBSD",
    description: "x86 guest in v86",
    icon: "px-linux",
    config: {
      memory_size: 268435456,
      hda: {
        url: "https://i.copy.sh/freebsd/.img",
        size: 2147483648,
        async: true,
        fixed_chunk_size: 1048576,
        use_parts: true,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "freedos",
    name: "FreeDOS",
    description: "x86 guest in v86",
    icon: "px-dosbox",
    config: {
      fda: {
        url: "https://i.copy.sh/freedos722.img",
        size: 737280,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "freegem",
    name: "Freedos with FreeGEM",
    description: "x86 guest in v86",
    icon: "px-dosbox",
    config: {
      hda: {
        url: "https://i.copy.sh/freegem/.bin",
        size: 209715200,
        async: true,
        fixed_chunk_size: 262144,
        use_parts: true,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "xcom",
    name: "Freedos with Xcom",
    description: "xcom.infora.hu/index.html",
    icon: "px-dosbox",
    config: {
      fda: {
        url: "https://i.copy.sh/xcom144.img",
        size: 1474560,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "freenos",
    name: "FreeNOS",
    description: "www.freenos.org",
    icon: "px-monitor",
    config: {
      memory_size: 268435456,
      cdrom: {
        url: "https://i.copy.sh/FreeNOS-1.0.3.iso",
        async: false,
        size: 11014144,
      },
      acpi: true,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "haiku-boot",
    name: "Haiku",
    description: "www.haiku-os.org",
    icon: "px-monitor",
    config: {
      memory_size: 536870912,
      hda: {
        url: "https://i.copy.sh/haiku-v5/.img",
        size: 1342177280,
        async: true,
        fixed_chunk_size: 1048576,
        use_parts: true,
      },
      acpi: true,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "helenos",
    name: "HelenOS",
    description: "www.helenos.org",
    icon: "px-monitor",
    config: {
      memory_size: 268435456,
      cdrom: {
        url: "https://i.copy.sh/HelenOS-0.14.1-ia32.iso",
        size: 25792512,
        async: false,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "hello-v86",
    name: "Hello v86",
    description: "x86 guest in v86",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/hello-v86.img",
        size: 512,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "house",
    name: "House",
    description: "programatica.cs.pdx.edu/House",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/hOp-0.8.img",
        size: 1474560,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "icaros",
    name: "Icaros Desktop",
    description: "vmwaros.blogspot.com",
    icon: "px-monitor",
    config: {
      memory_size: 536870912,
      cdrom: {
        url: "https://i.copy.sh/icaros-pc-i386-2.3/.iso",
        size: 726511616,
        async: true,
        fixed_chunk_size: 524288,
        use_parts: true,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "invaders",
    name: "Invaders",
    description: "github.com/nanochess/Invaders",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/invaders.img",
        size: 512,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "ipxe",
    name: "iPXE",
    description: "ipxe.org",
    icon: "px-monitor",
    config: {
      cdrom: {
        url: "https://i.copy.sh/ipxe.iso",
        size: 4194304,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "jx",
    name: "JX",
    description: "www4.cs.fau.de/Projects/JX/index.html",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/jx-demo.img",
        size: 1474560,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "kolibrios",
    name: "KolibriOS",
    description: "kolibrios.org/en",
    icon: "px-monitor",
    config: {
      fda: {
        url: "//builds.kolibrios.org/en_US/data/data/kolibri.img",
        size: 1474560,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "leetos",
    name: "lEEt/OS",
    description: "sininenankka.dy.fi/leetos/index.php",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/leetos.img",
        size: 1474560,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "linux26",
    name: "Linux",
    description: "x86 guest in v86",
    icon: "px-linux",
    config: {
      cdrom: {
        url: "https://i.copy.sh/linux.iso",
        size: 6547456,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "littlekernel",
    name: "Little Kernel",
    description: "github.com/littlekernel/lk",
    icon: "px-monitor",
    config: {
      multiboot: {
        url: "https://i.copy.sh/littlekernel-multiboot.img",
        async: false,
        size: 969580,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "mcp",
    name: "M/CP",
    description: "github.com/ybuzoku/MCP",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/mcp2.img",
        size: 512,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "mikeos",
    name: "MikeOS",
    description: "mikeos.sourceforge.net",
    icon: "px-monitor",
    config: {
      cdrom: {
        url: "https://i.copy.sh/mikeos.iso",
        size: 3311616,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "minix",
    name: "Minix",
    description: "www.minix3.org",
    icon: "px-monitor",
    config: {
      memory_size: 268435456,
      cdrom: {
        url: "https://i.copy.sh/minix-3.3.0/.iso",
        size: 605581312,
        async: true,
        fixed_chunk_size: 1048576,
        use_parts: true,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "mobius",
    name: "Mobius",
    description: "x86 guest in v86",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/mobius-fd-release5.img",
        size: 1474560,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "mojo",
    name: "Mojo OS",
    description: "archiveos.org/mojoos",
    icon: "px-monitor",
    config: {
      cdrom: {
        url: "https://i.copy.sh/mojo-0.2.2.iso",
        size: 4048896,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "msdos4",
    name: "MS-DOS 4",
    description: "x86 guest in v86",
    icon: "px-dosbox",
    config: {
      fda: {
        url: "https://i.copy.sh/msdos4.img",
        size: 1474560,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "msdos",
    name: "MS-DOS 6.22",
    description: "x86 guest in v86",
    icon: "px-dosbox",
    config: {
      hda: {
        url: "https://i.copy.sh/msdos622/.img",
        size: 67108864,
        async: true,
        fixed_chunk_size: 262144,
        use_parts: true,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "mu",
    name: "Mu",
    description: "github.com/akkartik/mu",
    icon: "px-monitor",
    config: {
      hda: {
        url: "https://i.copy.sh/mu-shell.img",
        size: 10321920,
        async: false,
      },
      memory_size: 268435456,
      mouse_disabled_default: true,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "nanoshell",
    name: "NanoShell",
    description: "github.com/iProgramMC/NanoShellOS",
    icon: "px-monitor",
    config: {
      cdrom: {
        url: "https://i.copy.sh/nanoshell.iso",
        size: 6785024,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "netboot-xyz",
    name: "netboot.xyz",
    description: "netboot.xyz",
    icon: "px-monitor",
    config: {
      cdrom: {
        url: "https://i.copy.sh/netboot.xyz.iso",
        size: 2398208,
        async: false,
      },
      net_device_type: "virtio",
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "netbsd",
    name: "NetBSD",
    description: "x86 guest in v86",
    icon: "px-linux",
    config: {
      hda: {
        url: "https://i.copy.sh/netbsd/.img",
        size: 511000064,
        async: true,
        fixed_chunk_size: 1048576,
        use_parts: true,
      },
      memory_size: 268435456,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "newos",
    name: "NewOS",
    description: "newos.org",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/newos-flp.img",
        size: 1474560,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "newos-notion",
    name: "NewOS Notion",
    description: "notion.muelln-kommune.net/newos.html",
    icon: "px-monitor",
    config: {
      hda: {
        url: "https://i.copy.sh/newos-notion.img",
        size: 4128768,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "nodeos",
    name: "NodeOS",
    description: "x86 guest in v86",
    icon: "px-monitor",
    config: {
      bzimage: {
        url: "https://i.copy.sh/nodeos-kernel.bin",
        size: 14452000,
        async: false,
      },
      cmdline: "tsc=reliable mitigations=off random.trust_cpu=on",
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "nopeos",
    name: "Nope OS",
    description: "github.com/d99kris/nopeos",
    icon: "px-monitor",
    config: {
      cdrom: {
        url: "https://i.copy.sh/nopeos-0.1.iso",
        size: 532480,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "oberon",
    name: "Oberon",
    description: "x86 guest in v86",
    icon: "px-monitor",
    config: {
      hda: {
        url: "https://i.copy.sh/oberon.img",
        size: 25165824,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "openbsd-boot",
    name: "OpenBSD",
    description: "x86 guest in v86",
    icon: "px-linux",
    config: {
      hda: {
        url: "https://i.copy.sh/openbsd/.img",
        size: 1073741824,
        async: true,
        fixed_chunk_size: 1048576,
        use_parts: true,
      },
      memory_size: 268435456,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "openwrt",
    name: "OpenWrt",
    description: "x86 guest in v86",
    icon: "px-linux",
    config: {
      hda: {
        url: "https://i.copy.sh/openwrt-18.06.1-x86-legacy-combined-squashfs.img",
        size: 19846474,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "os64",
    name: "OS64",
    description: "os64.blogspot.com",
    icon: "px-monitor",
    config: {
      cdrom: {
        url: "https://i.copy.sh/os64boot.iso",
        size: 5580800,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "pcmos",
    name: "PC-MOS/386",
    description: "github.com/roelandjansen/pcmos386v501",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/PCMOS386-9-user-patched.img",
        size: 1474560,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "pillman",
    name: "Pillman",
    description: "github.com/nanochess/Pillman",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/pillman.img",
        size: 512,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "prettyos",
    name: "PrettyOS",
    description: "www.prettyos.de/Image.html",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/prettyos.img",
        size: 1474560,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "psychdos",
    name: "PsychDOS",
    description: "psychoslinux.gitlab.io/DOS/INDEX.HTM",
    icon: "px-dosbox",
    config: {
      hda: {
        url: "https://i.copy.sh/psychdos/.img",
        size: 549453824,
        async: true,
        fixed_chunk_size: 262144,
        use_parts: true,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "qnx",
    name: "QNX 4.05",
    description: "x86 guest in v86",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/qnx-demo-network-4.05.img",
        size: 1474560,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "quantixos",
    name: "QuantixOS",
    description: "github.com/MrGilli/QuantixOS",
    icon: "px-monitor",
    config: {
      cdrom: {
        url: "https://i.copy.sh/quantixos.iso",
        size: 11784192,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "reactos-boot",
    name: "ReactOS",
    description: "reactos.org",
    icon: "px-monitor",
    config: {
      memory_size: 536870912,
      hda: {
        url: "https://i.copy.sh/reactos-v2/.img",
        size: 681574400,
        async: true,
        fixed_chunk_size: 1048576,
        use_parts: true,
      },
      acpi: true,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "redox-boot",
    name: "Redox",
    description: "www.redox-os.org",
    icon: "px-linux",
    config: {
      hda: {
        url: "https://i.copy.sh/redox_demo_i686_2024-09-07_1225_harddrive/.img",
        size: 671088640,
        async: true,
        fixed_chunk_size: 1048576,
        use_parts: true,
      },
      memory_size: 1073741824,
      acpi: true,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "sanos",
    name: "Sanos",
    description: "www.jbox.dk/sanos",
    icon: "px-monitor",
    config: {
      memory_size: 134217728,
      hda: {
        url: "https://i.copy.sh/sanos-flp.img",
        async: false,
        size: 1474560,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "sectorforth",
    name: "sectorforth",
    description: "github.com/cesarblum/sectorforth",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/sectorforth.img",
        size: 512,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "sectorlisp",
    name: "SectorLISP",
    description: "justine.lol/sectorlisp2",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/sectorlisp-friendly.bin",
        size: 512,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "serenity-boot",
    name: "SerenityOS",
    description: "serenityos.org",
    icon: "px-monitor",
    config: {
      hda: {
        url: "https://i.copy.sh/serenity-v3/.img.zst",
        size: 734003200,
        async: true,
        fixed_chunk_size: 1048576,
        use_parts: true,
      },
      memory_size: 536870912,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "copy-skiffos",
    name: "SkiffOS",
    description: "x86 guest in v86",
    icon: "px-linux",
    config: {
      cdrom: {
        url: "https://i.copy.sh/skiffos/.iso",
        size: 124672000,
        async: true,
        fixed_chunk_size: 1048576,
        use_parts: true,
      },
      memory_size: 536870912,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "skift",
    name: "Skift",
    description: "skiftos.org",
    icon: "px-monitor",
    config: {
      cdrom: {
        url: "https://i.copy.sh/skift-20200910.iso",
        size: 64452608,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "slitaz",
    name: "SliTaz",
    description: "slitaz.org",
    icon: "px-linux",
    config: {
      memory_size: 536870912,
      hda: {
        url: "https://i.copy.sh/slitaz-rolling-2024.iso",
        size: 56573952,
        async: false,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "snowdrop",
    name: "Snowdrop",
    description: "www.sebastianmihai.com/snowdrop",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/snowdrop.img",
        size: 1474560,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "solos",
    name: "Sol OS",
    description: "oby.ro/os",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/os8.img",
        size: 1474560,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "sortix",
    name: "Sortix",
    description: "x86 guest in v86",
    icon: "px-linux",
    config: {
      cdrom: {
        url: "https://i.copy.sh/sortix-1.0-i686.iso",
        size: 71075840,
        async: false,
      },
      memory_size: 536870912,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "soso",
    name: "Soso",
    description: "github.com/ozkl/soso",
    icon: "px-monitor",
    config: {
      cdrom: {
        url: "https://i.copy.sh/soso.iso",
        size: 22546432,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "squeaknos",
    name: "SqueakNOS",
    description: "squeaknos.blogspot.com",
    icon: "px-monitor",
    config: {
      cdrom: {
        url: "https://i.copy.sh/SqueakNOS.iso",
        size: 61171712,
        async: false,
      },
      memory_size: 536870912,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "stillalive",
    name: "Still Alive",
    description: "github.com/maniekx86/stillalive-os",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/stillalive-os.img",
        size: 368640,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "syllable",
    name: "Syllable",
    description: "syllable.metaproject.frl",
    icon: "px-monitor",
    config: {
      memory_size: 536870912,
      hda: {
        url: "https://i.copy.sh/syllable-destop-0.6.7/.img",
        async: true,
        size: 524288000,
        fixed_chunk_size: 524288,
        use_parts: true,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "t3xforth",
    name: "T3XFORTH",
    description: "t3x.org/t3xforth",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/t3xforth.img",
        size: 1474560,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "tetros",
    name: "TetrOS",
    description: "github.com/daniel-e/tetros",
    icon: "px-monitor",
    config: {
      fda: {
        url: "https://i.copy.sh/tetros.img",
        size: 512,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "tilck",
    name: "Tilck",
    description: "github.com/vvaltchev/tilck",
    icon: "px-monitor",
    config: {
      memory_size: 134217728,
      hda: {
        url: "https://i.copy.sh/tilck.img",
        async: false,
        size: 37748736,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "tinyaros",
    name: "Tiny Aros",
    description: "www.tinyaros.it",
    icon: "px-monitor",
    config: {
      memory_size: 536870912,
      cdrom: {
        url: "https://i.copy.sh/tinyaros-pc-i386/.iso",
        size: 111175680,
        async: true,
        fixed_chunk_size: 524288,
        use_parts: true,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "tinycore",
    name: "Tinycore",
    description: "www.tinycorelinux.net",
    icon: "px-linux",
    config: {
      memory_size: 268435456,
      hda: {
        url: "https://i.copy.sh/TinyCore-11.0.iso",
        size: 19922944,
        async: false,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "toaruos",
    name: "ToaruOS",
    description: "toaruos.org",
    icon: "px-linux",
    config: {
      memory_size: 536870912,
      cdrom: {
        url: "https://i.copy.sh/toaruos-1.6.1-core.iso",
        size: 67567616,
        async: false,
      },
      acpi: true,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "unix-v7",
    name: "Unix V7",
    description: "x86 guest in v86",
    icon: "px-linux",
    config: {
      hda: {
        url: "https://i.copy.sh/unix-v7x86-0.8a/.img",
        size: 152764416,
        async: true,
        fixed_chunk_size: 262144,
        use_parts: true,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "vanadium",
    name: "Vanadium OS",
    description: "www.durlej.net/software.html",
    icon: "px-monitor",
    config: {
      cdrom: {
        url: "https://i.copy.sh/vanadiumos.iso",
        size: 8388608,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "windows1",
    name: "Windows 1.01",
    description: "x86 guest in v86",
    icon: "px-dosbox",
    config: {
      fda: {
        url: "https://i.copy.sh/windows101.img",
        size: 1474560,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "windows2",
    name: "Windows 2.03",
    description: "x86 guest in v86",
    icon: "px-dosbox",
    config: {
      hda: {
        url: "https://i.copy.sh/windows2.img",
        size: 4177920,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "windows2000-boot",
    name: "Windows 2000",
    description: "Windows 2000 — curated for v86 and QEMU with period-correct guest tools",
    icon: "px-dosbox",
    config: {
      memory_size: 536870912,
      hda: {
        url: "https://i.copy.sh/windows2k-v2/.img",
        size: 2147483648,
        async: true,
        fixed_chunk_size: 262144,
        use_parts: true,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "windowsxp",
    name: "Windows XP",
    description: "x86 guest in v86",
    icon: "px-dosbox",
    config: {
      memory_size: 536870912,
      hda: {
        // Re-hosted on pc's own R2 (a proprietary image copy.sh doesn't serve;
        // mirrored by .github/workflows/mirror-winxp-disc.yml). The preview
        // Worker synthesizes copy.sh-style byte-range parts
        // (winxp/<start>-<end>.img) from the single winxp/disk.img object, so
        // this standard async/use_parts streaming — v86 AND the derived qemu
        // profile — works unchanged, and the bytes come back CORP+CORS so the
        // COEP-isolated page can load them (copy.sh's images send CORS; this
        // one couldn't be hotlinked, hence the re-host). Size is exact
        // (6144 × 262144), so every part is a full-size range.
        url: "https://pc-previews.eric-c6b.workers.dev/packages/winxp/.img",
        size: 1610612736,
        async: true,
        fixed_chunk_size: 262144,
        use_parts: true,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "windows30-old",
    name: "Windows 3.0",
    description: "x86 guest in v86",
    icon: "px-dosbox",
    config: {
      memory_size: 67108864,
      cdrom: {
        url: "https://i.copy.sh/Win30.iso",
        size: 7774208,
        async: false,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "windows31",
    name: "Windows 3.1",
    description: "x86 guest in v86",
    icon: "px-dosbox",
    config: {
      memory_size: 67108864,
      hda: {
        url: "https://i.copy.sh/win31.img",
        async: false,
        size: 34463744,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "windows95",
    name: "Windows 95",
    description: "x86 guest in v86",
    icon: "px-dosbox",
    config: {
      memory_size: 67108864,
      hda: {
        url: "https://i.copy.sh/windows95-v2/.img",
        size: 471859200,
        async: true,
        fixed_chunk_size: 262144,
        use_parts: true,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "windows98-boot",
    name: "Windows 98",
    description: "x86 guest in v86",
    icon: "px-dosbox",
    config: {
      memory_size: 134217728,
      hda: {
        url: "https://i.copy.sh/windows98/.img",
        size: 314572800,
        async: true,
        fixed_chunk_size: 262144,
        use_parts: true,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "windows-me",
    name: "Windows ME",
    description: "x86 guest in v86",
    icon: "px-dosbox",
    config: {
      memory_size: 268435456,
      hda: {
        url: "https://i.copy.sh/windowsme-v3/.img",
        size: 1073741824,
        async: true,
        fixed_chunk_size: 262144,
        use_parts: true,
      },
      state: {
        url: "https://i.copy.sh/windows-me_state-v3.bin.zst",
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "windowsnt3",
    name: "Windows NT 3.1",
    description: "x86 guest in v86",
    icon: "px-dosbox",
    config: {
      memory_size: 268435456,
      hda: {
        url: "https://i.copy.sh/winnt31/.img",
        size: 91226112,
        async: true,
        fixed_chunk_size: 262144,
        use_parts: true,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "windowsnt35",
    name: "Windows NT 3.51",
    description: "x86 guest in v86",
    icon: "px-dosbox",
    config: {
      memory_size: 268435456,
      hda: {
        url: "https://i.copy.sh/windowsnt351-v2/.img",
        size: 163577856,
        async: true,
        fixed_chunk_size: 262144,
        use_parts: true,
      },
      vga_memory_size: 8388608,
    },
  },
  {
    id: "windowsnt4",
    name: "Windows NT 4.0",
    description: "x86 guest in v86",
    icon: "px-dosbox",
    config: {
      memory_size: 536870912,
      hda: {
        url: "https://i.copy.sh/winnt4_noacpi/.img",
        size: 523837440,
        async: true,
        fixed_chunk_size: 262144,
        use_parts: true,
      },
      cpuid_level: 2,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "xenus",
    name: "XENUS",
    description: "www.durlej.net/xenus",
    icon: "px-monitor",
    config: {
      hda: {
        url: "https://i.copy.sh/xenushdd.img",
        size: 52428800,
        async: false,
      },
      memory_size: 134217728,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "xpud",
    name: "xPUD",
    description: "x86 guest in v86",
    icon: "px-monitor",
    config: {
      cdrom: {
        url: "https://i.copy.sh/xpud-0.9.2.iso",
        size: 67108864,
        async: false,
      },
      memory_size: 268435456,
      vga_memory_size: 8388608,
    },
  },
  {
    id: "xwoaf",
    name: "xwoaf",
    description: "pupngo.dk/xwinflpy/xwoaf_rebuild.html",
    icon: "px-monitor",
    config: {
      memory_size: 268435456,
      cdrom: {
        url: "https://i.copy.sh/xwoaf_rebuild4.iso",
        size: 2205696,
        async: false,
      },
      vga_memory_size: 8388608,
    },
  },
];

export default V86_PROFILES;
