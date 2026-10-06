/* ABI declarations for optional geometry probes. WASI ioctl rejects these;
 * portable callers then use their ordinary-file fallback. No device emulation. */
#ifndef _COMPAT_LINUX_HDREG_H
#define _COMPAT_LINUX_HDREG_H
struct hd_geometry {
    unsigned char heads, sectors;
    unsigned short cylinders;
    unsigned long start;
};
#define HDIO_GETGEO 0x0301
#endif
