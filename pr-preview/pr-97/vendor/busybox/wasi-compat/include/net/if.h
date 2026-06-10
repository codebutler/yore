#ifndef _COMPAT_NET_IF_H
#define _COMPAT_NET_IF_H
struct ifreq { char ifr_name[16]; char ifr_ifrn[24]; };
unsigned if_nametoindex(const char *);
char *if_indextoname(unsigned, char *);
#endif
