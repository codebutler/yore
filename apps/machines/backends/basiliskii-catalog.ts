// Basilisk II gallery catalog — pure data, no imports.
export const BASILISKII_PROFILES = [
  {
    id: "sys75",
    name: "Mac OS — System 7.5",
    description: "Quadra 650 · 640×480 · Basilisk II",
    icon: "px-computer",
    config: {
      rom: "vendor/basiliskii/Quadra-650.rom",
      diskPackage: "system75",
      disk: "System-7.5.HD.dsk.gz",
      // What a new machine boots on top of the stock disk: the blocks one
      // session with AppleTalk set Active changed (vendor/basiliskii/SOURCE.md).
      // A machine with its own saved disk never uses it.
      diskLayer: "vendor/basiliskii/System-7.5.HD.appletalk-layer.cbhd",
      // Infinite Mac's System 7.5 image aliases "Infinite HD"; mount the
      // stub library volume so the desktop alias resolves.
      infiniteHd: "vendor/basiliskii/Infinite-HD.dsk",
      ramsize: 16 * 1024 * 1024,
      screen: [640, 480] as [number, number],
    },
  },
];
