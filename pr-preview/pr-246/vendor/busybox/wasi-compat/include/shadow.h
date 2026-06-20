#ifndef _COMPAT_SHADOW_H
#define _COMPAT_SHADOW_H
#include <stddef.h>
#include <stdio.h>
struct spwd {
  char *sp_namp; char *sp_pwdp;
  long sp_lstchg, sp_min, sp_max, sp_warn, sp_inact, sp_expire;
  unsigned long sp_flag;
};
struct spwd *getspnam(const char *);
struct spwd *getspent(void);
void setspent(void); void endspent(void);
int getspnam_r(const char *, struct spwd *, char *, size_t, struct spwd **);
struct spwd *fgetspent(FILE *);
struct spwd *sgetspent(const char *);
int putspent(const struct spwd *, FILE *);
int lckpwdf(void); int ulckpwdf(void);
#endif
