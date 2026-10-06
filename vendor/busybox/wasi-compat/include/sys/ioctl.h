#ifndef _COMPAT_SYS_IOCTL_H
#define _COMPAT_SYS_IOCTL_H
#include_next <sys/ioctl.h>
/* Request encoding only. The WASI bridge rejects unsupported device probes. */
#ifndef _IO
#define _IOC(dir,type,nr,size) (((dir) << 30) | ((size) << 16) | ((type) << 8) | (nr))
#define _IO(type,nr) _IOC(0,type,nr,0)
#define _IOR(type,nr,arg) _IOC(2U,type,nr,sizeof(arg))
#define _IOW(type,nr,arg) _IOC(1U,type,nr,sizeof(arg))
#define _IOWR(type,nr,arg) _IOC(3U,type,nr,sizeof(arg))
#endif
#endif
