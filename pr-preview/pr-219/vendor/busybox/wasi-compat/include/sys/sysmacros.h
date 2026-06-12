#ifndef _COMPAT_SYS_SYSMACROS_H
#define _COMPAT_SYS_SYSMACROS_H
#define major(x)       ((int)(((unsigned)(x) >> 8) & 0xff))
#define minor(x)       ((int)((x) & 0xff))
#define makedev(ma,mi) (((ma) << 8) | ((mi) & 0xff))
#endif
