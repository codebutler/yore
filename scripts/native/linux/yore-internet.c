// `yore-internet <program> [argument …]`: becomes a program that has the Internet and
// nothing nearer: not the ports this computer answers on, for itself (127.0.0.1) or
// for others, not the abstract sockets of the session's services, not the local
// network. The program runs in a network of its own that `pasta` makes. pasta opens
// its connections from here, so it would reach all of that but this computer's
// loopback. In the new network that is closed again before the program starts, which
// has no right there to open it. (A sandbox takes that from it: bubblewrap.ts.)
//
// - Private, shared and link-local addresses and those this computer has now lead
//   nowhere. A public one that it gets later is not closed.
// - A program that names the network card itself is past the kernel's routes: any
//   address is a neighbour then, which pasta would answer for. So no neighbour is
//   looked for, and there are two: the way out and the name server.
// - Only IPv4.
//
// `yore-internet --check` tries it, ends with 0 only if all of that was done, and
// prints the name server that a program in there asks. Who would start a program asks
// first, and gives it no network otherwise.
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <net/if_arp.h>
#include <net/route.h>
#include <signal.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <unistd.h>

#define CARD "net0"
// From a range that is only for examples (RFC 5737).
#define ADDRESS "192.0.2.1"
#define WAY_OUT "192.0.2.2"
#define NAME_SERVER "192.0.2.3"
/// pasta's end of the card.
#define FAR_END "9a:55:9a:55:9a:55"

#define INSIDE "--inside"
#define CHECK "--check"

struct range {
  const char *start;
  int bits;
};
static const struct range NOT_THE_INTERNET[] = {
    {"0.0.0.0", 8},     {"10.0.0.0", 8},   {"100.64.0.0", 10}, {"169.254.0.0", 16}, {"172.16.0.0", 12},
    {"192.168.0.0", 16}, {"192.0.0.0", 24}, {"198.18.0.0", 15}, {"224.0.0.0", 4},    {"240.0.0.0", 4},
};

static int fail(const char *what) {
  fprintf(stderr, "yore-internet: %s: %s\n", what, strerror(errno));
  return 126;
}

/// The network this process is in. 0: it could not be told.
static unsigned long network(void) {
  struct stat about;
  return stat("/proc/self/ns/net", &about) ? 0 : (unsigned long)about.st_ino;
}

static struct sockaddr_in address(const char *text) {
  struct sockaddr_in made = {.sin_family = AF_INET, .sin_port = htons(9)};
  if (inet_pton(AF_INET, text, &made.sin_addr) != 1) made.sin_family = AF_UNSPEC;
  return made;
}

/// Nothing goes to `start` and what follows it in its range from here on: tried too.
static bool lead_nowhere(int any, const char *start, int bits) {
  struct sockaddr_in to = address(start);
  if (to.sin_family != AF_INET) return errno = EINVAL, false;
  struct sockaddr_in mask = {.sin_family = AF_INET, .sin_addr.s_addr = htonl(0xffffffffu << (32 - bits))};
  struct rtentry way = {.rt_flags = RTF_UP | RTF_REJECT | (bits == 32 ? RTF_HOST : 0)};
  memcpy(&way.rt_dst, &to, sizeof to);
  memcpy(&way.rt_genmask, &mask, sizeof mask);
  // (An address may be given twice.)
  if (ioctl(any, SIOCADDRT, &way) && errno != EEXIST) return false;
  if (bits < 32) to.sin_addr.s_addr |= htonl(1);
  int tried = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0);
  if (tried < 0) return false;
  bool is_open = connect(tried, (struct sockaddr *)&to, sizeof to) == 0;
  close(tried);
  errno = EEXIST;
  return !is_open;
}

static bool look_for_no_neighbour(const char *how) {
  char path[128];
  snprintf(path, sizeof path, "/proc/sys/net/ipv4/neigh/" CARD "/%s", how);
  int file = open(path, O_WRONLY | O_CLOEXEC);
  if (file < 0) return false;
  bool done = write(file, "0", 1) == 1;
  int why = errno;
  close(file);
  errno = why;
  return done;
}

static bool is_neighbour(int any, const char *text) {
  struct sockaddr_in who = address(text);
  struct arpreq entry = {.arp_flags = ATF_PERM | ATF_COM, .arp_ha.sa_family = ARPHRD_ETHER, .arp_dev = CARD};
  memcpy(&entry.arp_pa, &who, sizeof who);
  unsigned char *at = (unsigned char *)entry.arp_ha.sa_data;
  sscanf(FAR_END, "%hhx:%hhx:%hhx:%hhx:%hhx:%hhx", at, at + 1, at + 2, at + 3, at + 4, at + 5);
  return ioctl(any, SIOCSARP, &entry) == 0;
}

/// In the new network, as its administrator. `outside` is the one that it must not be,
/// `own` this computer's addresses, with a comma after each.
static int inside(const char *outside, char *own, char **command) {
  unsigned long here = network();
  if (!here || here == strtoul(outside, NULL, 10)) return errno = EPERM, fail("no network of its own");
  int any = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0);
  if (any < 0) return fail("socket");
  if (!look_for_no_neighbour("mcast_solicit") || !look_for_no_neighbour("ucast_solicit") ||
      !look_for_no_neighbour("app_solicit") || !is_neighbour(any, WAY_OUT) || !is_neighbour(any, NAME_SERVER))
    return fail("the neighbours cannot be closed");
  for (size_t i = 0; i < sizeof NOT_THE_INTERNET / sizeof *NOT_THE_INTERNET; i++)
    if (!lead_nowhere(any, NOT_THE_INTERNET[i].start, NOT_THE_INTERNET[i].bits))
      return fail(NOT_THE_INTERNET[i].start);
  for (char *each = strtok(own, ","); each; each = strtok(NULL, ","))
    if (!lead_nowhere(any, each, 32)) return fail(each);
  close(any);
  if (!strcmp(command[0], CHECK)) return puts(NAME_SERVER) < 0 ? 1 : 0;
  sigset_t none;
  sigemptyset(&none);
  sigprocmask(SIG_SETMASK, &none, NULL);
  execvp(command[0], command);
  fail(command[0]);
  return 127;
}

/// This computer's IPv4 addresses but for its loopback, with a comma after each.
static char *own_addresses(void) {
  struct ifaddrs *all;
  if (getifaddrs(&all)) return NULL;
  char *text = NULL;
  size_t length = 0;
  FILE *made = open_memstream(&text, &length);
  for (struct ifaddrs *each = all; made && each; each = each->ifa_next) {
    if (!each->ifa_addr || each->ifa_addr->sa_family != AF_INET) continue;
    struct in_addr at = ((struct sockaddr_in *)(void *)each->ifa_addr)->sin_addr;
    if (ntohl(at.s_addr) >> 24 != 127) fprintf(made, "%s,", inet_ntoa(at));
  }
  freeifaddrs(all);
  return made && fclose(made) == 0 ? text : NULL;
}

int main(int argc, char **argv) {
  if (argc > 4 && !strcmp(argv[1], INSIDE)) return inside(argv[2], argv[3], argv + 4);
  if (argc < 2 || (argv[1][0] == '-' && strcmp(argv[1], CHECK))) {
    fputs("usage: yore-internet <program> [argument …]\n       yore-internet " CHECK "\n", stderr);
    return 64;
  }
  char self[4096] = "", outside[32];
  if (readlink("/proc/self/exe", self, sizeof self - 1) < 0) return fail("/proc/self/exe");
  snprintf(outside, sizeof outside, "%lu", network());
  char *own = own_addresses();
  if (!own) return fail("this computer's addresses");
  char *const pasta[] = {
      "pasta", "--foreground", "--quiet", "--ipv4-only", "--config-net", "--no-dhcp",
      "--ns-ifname", CARD, "--address", ADDRESS, "--netmask", "29", "--gateway", WAY_OUT,
      "--mac-addr", FAR_END, "--dns-forward", NAME_SERVER,
      // No way to this computer's loopback, and no port leads in or out.
      "--map-host-loopback", "none", "--map-guest-addr", "none",
      "--tcp-ports", "none", "--udp-ports", "none", "--tcp-ns", "none", "--udp-ns", "none",
      "--pass-fds", "--", self, INSIDE, outside, own,
  };
  const size_t before = sizeof pasta / sizeof *pasta;
  char **command = calloc(before + (size_t)argc, sizeof *command);
  if (!command) return fail("memory");
  memcpy(command, pasta, sizeof pasta);
  memcpy(command + before, argv + 1, (size_t)argc * sizeof *argv);
  // Asked to end, pasta would at once, and the program with it. It waits for the
  // program, which is asked too and may have something to save.
  sigset_t asked;
  sigemptyset(&asked);
  sigaddset(&asked, SIGTERM);
  sigprocmask(SIG_BLOCK, &asked, NULL);
  execvp(command[0], command);
  return fail("pasta");
}
